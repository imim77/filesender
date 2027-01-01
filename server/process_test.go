package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const runServerEnv = "FILESENDER_TEST_RUN_SERVER"

// TestMain lets tests start the real server by running the test binary again.
func TestMain(m *testing.M) {
	if os.Getenv(runServerEnv) != "" {
		main()
		return
	}
	os.Exit(m.Run())
}

type serverProcess struct {
	cmd    *exec.Cmd
	url    string
	output *bytes.Buffer // stdout and stderr; read only after the process exits
}

// startServerProcess runs the server on addr without the project's .env file.
func startServerProcess(t *testing.T, addr string, env ...string) *serverProcess {
	t.Helper()
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	// The process is killed if the test ends or the server hangs.
	ctx, cancel := context.WithTimeout(t.Context(), 2*testTimeout)
	t.Cleanup(cancel)

	p := &serverProcess{
		cmd:    exec.CommandContext(ctx, os.Args[0]),
		url:    "ws://" + addr + "/ws",
		output: new(bytes.Buffer),
	}
	p.cmd.Dir = t.TempDir()
	p.cmd.Env = append([]string{runServerEnv + "=1", "HOST=" + host, "PORT=" + port}, env...)
	p.cmd.Stdout = p.output
	p.cmd.Stderr = p.output
	if err := p.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	return p
}

func (p *serverProcess) waitUntilReady(t *testing.T) {
	t.Helper()
	for deadline := time.Now().Add(testTimeout); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if conn, _, err := websocket.DefaultDialer.Dial(p.url, nil); err == nil {
			conn.Close()
			return
		}
	}
	t.Fatal("server did not start")
}

// wait returns the exit code, or -1 if the server had to be killed.
func (p *serverProcess) wait(t *testing.T) int {
	t.Helper()
	err := p.cmd.Wait()
	var exitErr *exec.ExitError
	if err != nil && !errors.As(err, &exitErr) {
		t.Fatal(err)
	}
	return p.cmd.ProcessState.ExitCode()
}

func freeAddr(t *testing.T) string {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().String()
}

func TestLogsContainNoSDPOrCandidates(t *testing.T) {
	const (
		ip        = "203.0.113.7"
		sdp       = "v=0\r\no=- 1 2 IN IP4 " + ip + "\r\n"
		candidate = `{"candidate":"candidate:1 1 udp 2122260223 ` + ip + ` 50000 typ host"}`
	)
	server := startServerProcess(t, freeAddr(t))
	server.waitUntilReady(t)
	sender, _ := dial(t, server.url)
	receiver, hello := dial(t, server.url)
	target := hello.Client.Id.String()

	send := func(msg WsClientMessage) {
		t.Helper()
		if err := sender.WriteJSON(msg); err != nil {
			t.Fatal(err)
		}
	}
	for _, to := range []string{"not-a-uuid", target} {
		send(WsClientMessage{Type: "OFFER", Target: to, SDP: sdp})
		send(WsClientMessage{Type: "ANSWER", Target: to, SDP: sdp})
		send(WsClientMessage{Type: "CANDIDATE", Target: to, Candidate: json.RawMessage(candidate)})
		send(WsClientMessage{Type: "UNKNOWN", Target: to, SDP: sdp, Candidate: json.RawMessage(candidate)})
	}
	for _, invalid := range []string{
		`{"type":"CANDIDATE","candidate":` + candidate,
		`{"type":"OFFER","sdp":` + candidate + `}`,
	} {
		if err := sender.WriteMessage(websocket.TextMessage, []byte(invalid)); err != nil {
			t.Fatal(err)
		}
	}
	// Its delivery means that the server has handled everything above.
	send(WsClientMessage{Type: "OFFER", Target: target, SessionID: "last", SDP: sdp})

	if got := readUntil(t, receiver, "OFFER").SDP; got != sdp {
		t.Errorf("OFFER sdp = %q, want %q", got, sdp)
	}
	if got := readUntil(t, receiver, "ANSWER").SDP; got != sdp {
		t.Errorf("ANSWER sdp = %q, want %q", got, sdp)
	}
	if got := string(readUntil(t, receiver, "CANDIDATE").Candidate); got != candidate {
		t.Errorf("CANDIDATE candidate = %s, want %s", got, candidate)
	}
	if got := readUntil(t, receiver, "OFFER").SessionID; got != "last" {
		t.Errorf("OFFER sessionId = %q, want last", got)
	}

	if err := server.cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	server.wait(t)
	output := server.output.String()
	if !strings.Contains(output, "invalid JSON") {
		t.Errorf("server output was not captured:\n%s", output)
	}
	for _, secret := range []string{ip, "v=0", "candidate:"} {
		if strings.Contains(output, secret) {
			t.Errorf("server output contains %q:\n%s", secret, output)
		}
	}
}

func TestServerExitsWhenPortIsTaken(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()

	server := startServerProcess(t, listener.Addr().String())
	if code := server.wait(t); code != 1 {
		t.Errorf("exit code = %d, want 1", code)
	}
	if output := server.output.String(); !strings.Contains(output, "error listening and serving") {
		t.Errorf("server output does not explain the failure:\n%s", output)
	}
}

func TestServerShutsDownOnInterrupt(t *testing.T) {
	server := startServerProcess(t, freeAddr(t))
	server.waitUntilReady(t)
	dial(t, server.url) // an open connection must not block the shutdown

	if err := server.cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	if code := server.wait(t); code != 0 {
		t.Errorf("exit code = %d, want 0:\n%s", code, server.output)
	}
}
