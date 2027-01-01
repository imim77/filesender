package main

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestMessageSizeLimit(t *testing.T) {
	url := startTestServer(t)
	receiver, hello := dial(t, url)
	sender, senderHello := dial(t, url)
	target := hello.Client.Id.String()

	// Much larger than a real SDP message, but still within the limit.
	sdp := strings.Repeat("a", 60<<10)
	if err := sender.WriteJSON(WsClientMessage{Type: "OFFER", Target: target, SDP: sdp}); err != nil {
		t.Fatal(err)
	}
	if got := readUntil(t, receiver, "OFFER").SDP; got != sdp {
		t.Errorf("received %d bytes of SDP, want %d", len(got), len(sdp))
	}

	// The write can fail if the server closes the connection before it ends.
	_ = sender.WriteJSON(WsClientMessage{Type: "ANSWER", Target: target, SDP: strings.Repeat("a", maxMessageSize)})
	receiver.SetReadDeadline(time.Now().Add(testTimeout))
	for {
		var msg serverMessage
		if err := receiver.ReadJSON(&msg); err != nil {
			t.Fatalf("waiting for LEFT: %v", err)
		}
		if msg.Type == "ANSWER" {
			t.Fatal("a message over the limit was delivered")
		}
		if msg.Type == "LEFT" && msg.PeerID == senderHello.Client.Id {
			break
		}
	}

	sender.SetReadDeadline(time.Now().Add(testTimeout))
	for {
		if _, _, err := sender.ReadMessage(); err != nil {
			if strings.Contains(err.Error(), "timeout") {
				t.Error("the connection is still open")
			}
			return
		}
	}
}

func TestUnresponsiveClientIsDisconnected(t *testing.T) {
	core := NewCore()
	core.pongWait = 500 * time.Millisecond
	url := serveCore(t, core)

	// Pings are answered only while a client reads, so this one never answers.
	_, silent := dial(t, url)
	live, liveHello := dial(t, url)
	if got := readUntil(t, live, "LEFT").PeerID; got != silent.Client.Id {
		t.Fatalf("client %v left, want the unresponsive %v", got, silent.Client.Id)
	}

	// The live client sends nothing but pongs for several more intervals.
	readErr := make(chan error, 1)
	go func() {
		live.SetReadDeadline(time.Now().Add(testTimeout))
		for {
			if _, _, err := live.ReadMessage(); err != nil {
				readErr <- err
				return
			}
		}
	}()
	select {
	case err := <-readErr:
		t.Fatalf("live client was disconnected: %v", err)
	case <-time.After(4 * core.pongWait):
	}
	if peers, _ := core.getPeers(uuid.Nil); len(peers) != 1 || peers[0].Id != liveHello.Client.Id {
		t.Errorf("connected clients = %v, want only the live one", peers)
	}
}

func TestInvalidTargetIsDropped(t *testing.T) {
	core := NewCore()
	// An invalid target used to be treated as the zero UUID.
	zero := newClient(nil, core)
	core.clients[uuid.Nil] = zero
	go core.run()

	sender := newClient(nil, core)
	core.sendTo("not-a-uuid", WsClientMessage{Type: "OFFER"}, sender)
	core.sendTo(uuid.Nil.String(), WsClientMessage{Type: "ANSWER"}, sender)

	select {
	case got := <-zero.send:
		if msg, ok := got.(WsServerSdpMessage); !ok || msg.Type != "ANSWER" {
			t.Errorf("first delivered message = %+v, want the ANSWER with a valid target", got)
		}
	case <-time.After(testTimeout):
		t.Fatal("no message was delivered")
	}
}
