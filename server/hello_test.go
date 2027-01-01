package main

import (
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

// Every client must learn about every other one exactly once: from HELLO if the other
// joined first, and from JOIN if it joined later.
func TestConcurrentJoinsSeeEveryPeer(t *testing.T) {
	const clients = 100
	url := startTestServer(t)

	ids := make([]uuid.UUID, clients)
	seen := make([]map[uuid.UUID]int, clients)
	var wg sync.WaitGroup
	for i := range clients {
		wg.Go(func() {
			conn, _, err := websocket.DefaultDialer.Dial(url, nil)
			if err != nil {
				t.Errorf("join: %v", err)
				return
			}
			t.Cleanup(func() { conn.Close() })
			conn.SetReadDeadline(time.Now().Add(testTimeout))

			var hello serverMessage
			if err := conn.ReadJSON(&hello); err != nil {
				t.Errorf("waiting for HELLO: %v", err)
				return
			}
			if hello.Type != "HELLO" {
				t.Errorf("first message = %s, want HELLO", hello.Type)
				return
			}
			ids[i] = hello.Client.Id
			peers := make(map[uuid.UUID]int)
			for _, peer := range hello.Peers {
				peers[peer.Id]++
			}
			for len(peers) < clients-1 {
				var msg serverMessage
				if err := conn.ReadJSON(&msg); err != nil {
					t.Errorf("saw %d of %d peers: %v", len(peers), clients-1, err)
					return
				}
				// The server also sends JOIN to the client that joined.
				if msg.Type == "JOIN" && msg.Peer.Id != hello.Client.Id {
					peers[msg.Peer.Id]++
				}
			}
			seen[i] = peers
		})
	}
	wg.Wait()
	if t.Failed() {
		return
	}

	for i, peers := range seen {
		for _, id := range ids {
			want := 1
			if id == ids[i] {
				want = 0
			}
			if peers[id] != want {
				t.Errorf("client %d saw peer %v %d times, want %d", i, id, peers[id], want)
			}
		}
	}
}
