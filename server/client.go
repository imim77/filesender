package main

import (
	"encoding/json"
	"errors"
	"log"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/joho/godotenv"
)

const (
	defaultPongWait = 60 * time.Second
	writeWait       = 10 * time.Second
	// maxMessageSize is well above real SDP messages, which take a few KB.
	maxMessageSize = 64 << 10
)

type ErrorMessage struct {
	Type string `json:"type"`
	Code int    `json:"code"`
}

type ClientInfoWithoutId struct {
	Alias       string `json:"alias,omitempty"`
	DeviceModel string `json:"deviceModel,omitempty"`
	DeviceType  string `json:"deviceType,omitempty"`
	Token       string `json:"token,omitempty"`
}

type ClientInfo struct {
	Id uuid.UUID `json:"id"`
	ClientInfoWithoutId
}

type Client struct {
	core *Core
	conn *websocket.Conn
	send chan any
	// closeMessage is sent when send is closed, and is set only before that.
	closeMessage []byte
	// info is changed only through Core.updateInfo, on the readPump goroutine.
	// Every other goroutine must hold core.mu to read it.
	info ClientInfo
}

func newClient(connection *websocket.Conn, core *Core) *Client {
	return &Client{core: core, conn: connection, send: make(chan any, 256)}
}

// closeGoingAway ends the connection with code 1001, which tells the client to reconnect.
// Only Core can call it.
func (c *Client) closeGoingAway() {
	c.closeMessage = websocket.FormatCloseMessage(websocket.CloseGoingAway, "")
	close(c.send)
}

func (c *Client) readPump() {
	defer func() {
		c.core.unregister <- c
	}()

	c.conn.SetReadLimit(maxMessageSize)
	c.conn.SetReadDeadline(time.Now().Add(c.core.pongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(c.core.pongWait))
	})

	for {
		_, message, err := c.conn.ReadMessage()
		if err != nil {
			if errors.Is(err, websocket.ErrReadLimit) {
				slog.Warn("closing connection: message is too large", "limit", maxMessageSize)
			} else if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("error: %v", err)
			}
			return
		}
		var msg WsClientMessage
		if err := json.Unmarshal(message, &msg); err != nil {
			log.Printf("[%s] invalid JSON: %v", c.conn.RemoteAddr(), err)
			continue
		}
		switch msg.Type {
		case "UPDATE":
			if msg.Info != nil {
				peer := c.core.updateInfo(c, *msg.Info)
				c.core.broadcast <- UpdateMessage{Type: "UPDATE", Peer: peer}
			}
		case "OFFER", "ANSWER", "CANDIDATE":
			if msg.Target != "" {
				c.core.sendTo(msg.Target, msg, c)
			}
		}
	}
}

func (c *Client) writePump() {
	ticker := time.NewTicker(c.core.pongWait * 9 / 10)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()
	for {
		select {
		case message, ok := <-c.send:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				c.conn.WriteMessage(websocket.CloseMessage, c.closeMessage)
				return
			}
			if err := c.conn.WriteJSON(message); err != nil {
				return
			}

		case <-ticker.C:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func serveWs(core *Core, upgrader *websocket.Upgrader, w http.ResponseWriter, r *http.Request) {
	if err := godotenv.Load(); err != nil {
		slog.Error("error loading .env file", "error", err)
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		slog.Error("error upgrading a connection", "error", err, "origin", r.Header.Get("Origin"))
		return
	}
	client := newClient(conn, core)
	client.info.Id = uuid.New()
	externalIceServers, err := parseExternalIceServers(os.Getenv("EXTERNAL_ICE_SERVERS_JSON"))
	if err != nil {
		slog.Error("invalid EXTERNAL_ICE_SERVERS_JSON", "error", err)
		externalIceServers = nil
	}

	client.core.register <- registration{client: client, iceServers: externalIceServers}
	go client.readPump()
}
