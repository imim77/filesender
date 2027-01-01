package main

import (
	"errors"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestLeaveRemovesClientAtOnce(t *testing.T) {
	core := NewCore()
	url := serveCore(t, core)
	observer, observerHello := dial(t, url)
	sender, senderHello := dial(t, url)
	leaving, leavingHello := dial(t, url)
	id := leavingHello.Client.Id

	// The connection stays open, as behind a proxy that reports the end of it late.
	// Messages after the first LEAVE must not bring the client back.
	info := ClientInfoWithoutId{Alias: "left"}
	if err := leaving.WriteJSON(WsClientMessage{Type: "LEAVE"}); err != nil {
		t.Fatal(err)
	}
	// These writes can fail, because the server closes the connection.
	_ = leaving.WriteJSON(WsClientMessage{Type: "LEAVE"})
	_ = leaving.WriteJSON(WsClientMessage{Type: "UPDATE", Info: &info})
	if got := readUntil(t, observer, "LEFT").PeerID; got != id {
		t.Fatalf("client %v left, want %v", got, id)
	}
	if err := readCloseError(t, leaving); errors.Is(err, os.ErrDeadlineExceeded) {
		t.Error("the connection is still open")
	}
	leaving.Close()

	// The other clients can still reach each other, and hear about the departure only once.
	if err := sender.WriteJSON(WsClientMessage{Type: "OFFER", Target: observerHello.Client.Id.String(), SDP: "sdp"}); err != nil {
		t.Fatal(err)
	}
	observer.SetReadDeadline(time.Now().Add(testTimeout))
	for {
		var msg serverMessage
		if err := observer.ReadJSON(&msg); err != nil {
			t.Fatalf("waiting for OFFER: %v", err)
		}
		if msg.Type == "OFFER" {
			break
		}
		t.Errorf("unexpected %s after LEFT", msg.Type)
	}

	peers, _ := core.getPeers(uuid.Nil)
	if len(peers) != 2 || !slices.ContainsFunc(peers, func(p ClientInfo) bool { return p.Id == senderHello.Client.Id }) {
		t.Errorf("connected clients = %+v, want the two that stayed", peers)
	}
}
