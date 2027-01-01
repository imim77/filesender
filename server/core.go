package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
)

type WsClientMessage struct {
	Type      string               `json:"type"`
	SessionID string               `json:"sessionId,omitempty"`
	Target    string               `json:"target,omitempty"`
	SDP       string               `json:"sdp,omitempty"`
	Candidate json.RawMessage      `json:"candidate,omitempty"`
	Info      *ClientInfoWithoutId `json:"info,omitempty"`
}

type UpdateMessage struct {
	Type string     `json:"type"`
	Peer ClientInfo `json:"peer"`
}

type LeftMessage struct {
	Type   string    `json:"type"`
	PeerID uuid.UUID `json:"peerId"`
}

type WsServerSdpMessage struct {
	Type      string     `json:"type"`
	Peer      ClientInfo `json:"peer"`
	SessionID string     `json:"sessionId"`
	SDP       string     `json:"sdp"`
}

type WsServerCandidateMessage struct {
	Type      string          `json:"type"`
	Peer      ClientInfo      `json:"peer"`
	SessionID string          `json:"sessionId"`
	Candidate json.RawMessage `json:"candidate"`
}

type registration struct {
	client     *Client
	iceServers []IceServerInfo
}

// Core owns the connected clients. Only its run goroutine sends on or closes Client.send.
type Core struct {
	clients    map[uuid.UUID]*Client
	mu         sync.RWMutex
	broadcast  chan any
	register   chan registration
	unregister chan *Client
	sendToCh   chan Messeger
	stop       chan struct{}
	stopped    bool           // used only by the run goroutine
	writers    sync.WaitGroup // one for each client added to clients
	pongWait   time.Duration  // a client that does not answer pings for this long is disconnected
}

func NewCore() *Core {
	return &Core{
		clients:    make(map[uuid.UUID]*Client),
		broadcast:  make(chan any),
		register:   make(chan registration),
		unregister: make(chan *Client),
		sendToCh:   make(chan Messeger),
		stop:       make(chan struct{}),
		pongWait:   defaultPongWait,
	}
}

func (c *Core) run() {
	for {
		select {
		case r := <-c.register:
			c.addClient(r.client, r.iceServers)
		case client := <-c.unregister:
			c.mu.Lock()
			if _, ok := c.clients[client.info.Id]; ok {
				delete(c.clients, client.info.Id)
				close(client.send)
				if client.conn != nil {
					fmt.Printf("Delete client %v from the map\n", client.conn.RemoteAddr())
				}

				c.sendToAll(LeftMessage{
					Type:   "LEFT",
					PeerID: client.info.Id,
				})
			}
			c.mu.Unlock()
		case message := <-c.broadcast:
			c.mu.Lock()
			c.sendToAll(message)
			c.mu.Unlock()
		case dm := <-c.sendToCh:
			id := dm.getId()
			msg := dm.getMsg()
			c.mu.Lock()
			if client, ok := c.clients[id]; ok {
				select {
				case client.send <- msg:
				default:
					close(client.send)
					delete(c.clients, id)
				}
			}
			c.mu.Unlock()
		case <-c.stop:
			c.stopped = true
			c.mu.Lock()
			for id, client := range c.clients {
				client.closeGoingAway()
				delete(c.clients, id)
			}
			c.mu.Unlock()
		}
	}
}

// shutdown closes every connection and waits until the clients are told, or until ctx ends.
// Clients that connect later are closed as well. It can be called only once.
func (c *Core) shutdown(ctx context.Context) error {
	c.stop <- struct{}{}
	done := make(chan struct{})
	go func() {
		c.writers.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// addClient queues HELLO before the client can receive anything else. The peers in HELLO and
// the receivers of JOIN are the same clients, so none of them misses the other.
func (c *Core) addClient(client *Client, iceServers []IceServerInfo) {
	if c.stopped {
		client.closeGoingAway()
		go client.writePump()
		return
	}
	c.writers.Go(client.writePump)

	peers, _ := c.getPeers(client.info.Id)
	// The channel is new and empty, so this does not block.
	client.send <- HelloMessage{
		Type:       "HELLO",
		Client:     client.info,
		Peers:      peers,
		IceServers: iceServers,
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	c.clients[client.info.Id] = client
	c.sendToAll(JoinMessage{Type: "JOIN", Peer: client.info})
}

// sendToAll disconnects clients that are too slow to receive the message. c.mu must be locked.
func (c *Core) sendToAll(message any) {
	for id, client := range c.clients {
		select {
		case client.send <- message:
		default:
			close(client.send)
			delete(c.clients, id)
		}
	}
}

type Messeger interface {
	getId() uuid.UUID
	getMsg() any
}

type targetWsServerSDPMessage struct {
	id      uuid.UUID
	message WsServerSdpMessage
}

func (t targetWsServerSDPMessage) getId() uuid.UUID {
	return t.id
}

func (t targetWsServerSDPMessage) getMsg() any {
	return t.message
}

type targetWsServerCandidateMessage struct {
	id      uuid.UUID
	message WsServerCandidateMessage
}

func (t targetWsServerCandidateMessage) getId() uuid.UUID {
	return t.id
}

func (t targetWsServerCandidateMessage) getMsg() any {
	return t.message
}

func (c *Core) sendTo(targetId string, msg WsClientMessage, cli *Client) {
	id, err := uuid.Parse(targetId)
	if err != nil {
		slog.Warn("dropping message with an invalid target", "type", msg.Type)
		return
	}
	switch msg.Type {
	case "OFFER":
		c.sendToCh <- targetWsServerSDPMessage{id: id,
			message: WsServerSdpMessage{Type: "OFFER", Peer: cli.info, SessionID: msg.SessionID, SDP: msg.SDP}}
	case "ANSWER":
		c.sendToCh <- targetWsServerSDPMessage{id: id,
			message: WsServerSdpMessage{Type: "ANSWER", Peer: cli.info, SessionID: msg.SessionID, SDP: msg.SDP}}
	case "CANDIDATE":
		c.sendToCh <- targetWsServerCandidateMessage{id: id,
			message: WsServerCandidateMessage{Type: "CANDIDATE", Peer: cli.info, SessionID: msg.SessionID, Candidate: msg.Candidate}}
	default:
		slog.Error("unknown message type", "error", err)
	}
}

// updateInfo replaces the client's info and returns a copy that is safe to share.
func (c *Core) updateInfo(client *Client, info ClientInfoWithoutId) ClientInfo {
	c.mu.Lock()
	defer c.mu.Unlock()

	client.info.ClientInfoWithoutId = info
	return client.info
}

func (c *Core) getPeers(excludeId uuid.UUID) ([]ClientInfo, []*Client) {
	c.mu.RLock()
	defer c.mu.RUnlock()

	peers := make([]ClientInfo, 0, len(c.clients))
	result := make([]*Client, 0, len(c.clients))
	for id, client := range c.clients {
		if id == excludeId {
			continue
		}
		peers = append(peers, client.info)
		result = append(result, client)
	}
	return peers, result
}
