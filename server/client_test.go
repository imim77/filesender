package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

const testTimeout = 10 * time.Second

// serverMessage holds the fields of every message the server sends.
type serverMessage struct {
	Type       string          `json:"type"`
	Client     ClientInfo      `json:"client"`
	Peers      []ClientInfo    `json:"peers"`
	IceServers []IceServerInfo `json:"iceServers"`
	Peer       ClientInfo      `json:"peer"`
	PeerID     uuid.UUID       `json:"peerId"`
	SessionID  string          `json:"sessionId"`
	SDP        string          `json:"sdp"`
	Candidate  json.RawMessage `json:"candidate"`
}

func startTestServer(t *testing.T) string {
	t.Helper()
	return serveCore(t, NewCore())
}

func serveCore(t *testing.T, core *Core) string {
	t.Helper()
	go core.run()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serveWs(core, &websocket.Upgrader{}, nil, w, r)
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http")
}

// dial connects a client and returns it with its HELLO message.
func dial(t *testing.T, url string) (*websocket.Conn, serverMessage) {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn, readUntil(t, conn, "HELLO")
}

// readUntil skips messages until one of the given type arrives.
func readUntil(t *testing.T, conn *websocket.Conn, messageType string) serverMessage {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(testTimeout))
	for {
		var msg serverMessage
		if err := conn.ReadJSON(&msg); err != nil {
			t.Fatalf("waiting for %s: %v", messageType, err)
		}
		if msg.Type == messageType {
			return msg
		}
	}
}

// Run with -race: joining clients read the info that connected clients are changing.
func TestConcurrentJoinsAndUpdates(t *testing.T) {
	const updaters, updates, joiners = 4, 50, 20
	url := startTestServer(t)

	conns := make([]*websocket.Conn, updaters)
	for i := range conns {
		conns[i], _ = dial(t, url)
	}

	var wg sync.WaitGroup
	for i, conn := range conns {
		last := fmt.Sprintf("client-%d-%d", i, updates-1)
		wg.Go(func() {
			for n := range updates {
				info := ClientInfoWithoutId{Alias: fmt.Sprintf("client-%d-%d", i, n)}
				if err := conn.WriteJSON(WsClientMessage{Type: "UPDATE", Info: &info}); err != nil {
					t.Errorf("update: %v", err)
					return
				}
			}
		})
		// Keep reading, so the server does not drop the client, until its last update is out.
		wg.Go(func() {
			conn.SetReadDeadline(time.Now().Add(testTimeout))
			for {
				var msg serverMessage
				if err := conn.ReadJSON(&msg); err != nil {
					t.Errorf("waiting for %s: %v", last, err)
					return
				}
				if msg.Type == "UPDATE" && msg.Peer.Alias == last {
					return
				}
			}
		})
	}
	for range joiners {
		wg.Go(func() {
			conn, _, err := websocket.DefaultDialer.Dial(url, nil)
			if err != nil {
				t.Errorf("join: %v", err)
				return
			}
			defer conn.Close()
			conn.SetReadDeadline(time.Now().Add(testTimeout))
			if _, _, err := conn.ReadMessage(); err != nil {
				t.Errorf("join: %v", err)
			}
		})
	}
	wg.Wait()
	if t.Failed() {
		return
	}

	_, hello := dial(t, url)
	aliases := make(map[string]bool)
	for _, peer := range hello.Peers {
		aliases[peer.Alias] = true
	}
	for i := range updaters {
		if last := fmt.Sprintf("client-%d-%d", i, updates-1); !aliases[last] {
			t.Errorf("new client does not see the last update %q", last)
		}
	}
}
