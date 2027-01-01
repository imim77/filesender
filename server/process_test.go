package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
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

func TestICEServersAreReadOnlyAtStartup(t *testing.T) {
	const initial = "turn:initial.example.com"
	server := startServerProcess(t, freeAddr(t), `EXTERNAL_ICE_SERVERS_JSON=[{"urls":["`+initial+`"],"username":"u","credential":"c"}]`)
	server.waitUntilReady(t)
	// Reading this file, or a missing one, would log an error.
	env := filepath.Join(server.cmd.Dir, ".env")
	if err := os.WriteFile(env, []byte("not a valid line\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	for range 3 {
		_, hello := dial(t, server.url)
		if got := hello.IceServers; len(got) != 1 || !slices.Equal(got[0].URLs, []string{initial}) || got[0].Username != "u" || got[0].Credential != "c" {
			t.Errorf("ICE servers in HELLO = %+v, want the ones set at startup", got)
		}
	}

	if err := server.cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	server.wait(t)
	if output := server.output.String(); strings.Contains(output, ".env") {
		t.Errorf("the server read .env again:\n%s", output)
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

func TestServerShutsDownOnSignal(t *testing.T) {
	for _, sig := range []os.Signal{os.Interrupt, syscall.SIGTERM} {
		t.Run(sig.String(), func(t *testing.T) {
			server := startServerProcess(t, freeAddr(t))
			server.waitUntilReady(t)
			conns := make([]*websocket.Conn, 20)
			for i := range conns {
				conns[i], _ = dial(t, server.url)
			}

			start := time.Now()
			if err := server.cmd.Process.Signal(sig); err != nil {
				t.Fatal(err)
			}
			for i, conn := range conns {
				if err := readCloseError(t, conn); !websocket.IsCloseError(err, websocket.CloseGoingAway) {
					t.Errorf("client %d: connection ended with %v, want code 1001", i, err)
				}
			}
			if code := server.wait(t); code != 0 {
				t.Errorf("exit code = %d, want 0:\n%s", code, server.output)
			}
			if elapsed := time.Since(start); elapsed > 5*time.Second {
				t.Errorf("shutdown took %v", elapsed)
			}
		})
	}
}

// readCloseError reads until the connection ends and returns the reason.
func readCloseError(t *testing.T, conn *websocket.Conn) error {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(testTimeout))
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return err
		}
	}
}

func TestShutdownClosesLateClients(t *testing.T) {
	core := NewCore()
	url := serveCore(t, core)
	dial(t, url)
	if err := core.shutdown(t.Context()); err != nil {
		t.Fatal(err)
	}

	// The upgrade can finish after the other connections were closed.
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := readCloseError(t, conn); !websocket.IsCloseError(err, websocket.CloseGoingAway) {
		t.Errorf("connection ended with %v, want code 1001", err)
	}
}

func TestShutdownDoesNotWaitForStuckClients(t *testing.T) {
	core := NewCore()
	url := serveCore(t, core)
	dial(t, url) // never reads again

	// Fill the connection until the server cannot write to it any more.
	sender, _ := dial(t, url)
	info := ClientInfoWithoutId{Alias: strings.Repeat("a", 60<<10)}
	go func() {
		for sender.WriteJSON(WsClientMessage{Type: "UPDATE", Info: &info}) == nil {
		}
	}()
	// The sender does not read either. Both are dropped once their queues are full.
	for deadline := time.Now().Add(testTimeout); ; time.Sleep(10 * time.Millisecond) {
		if peers, _ := core.getPeers(uuid.Nil); len(peers) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the stuck clients were not dropped")
		}
	}

	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	if err := core.shutdown(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("shutdown = %v, want it to stop at the deadline", err)
	}
}
