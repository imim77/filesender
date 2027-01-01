package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
	"github.com/joho/godotenv"
)

func run(ctx context.Context, stdout, stderr io.Writer) error {
	ctx, cancel := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if err := godotenv.Load(".env"); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("failed to load .env file: %w", err)
	}
	externalIceServers, err := parseExternalIceServers(os.Getenv("EXTERNAL_ICE_SERVERS_JSON"))
	if err != nil {
		return fmt.Errorf("failed to parse ICE servers")
	}
	allowedOrigins, err := parseAllowedOrigins(os.Getenv("WEB_URL"))
	if err != nil {
		return fmt.Errorf("invalid WEB_URL: %w", err)
	}
	if len(allowedOrigins) == 0 {
		slog.Warn("WEB_URL is not set, so WebSocket connections from every website are accepted")
	}
	cfg := Config{
		Host:               os.Getenv("HOST"),
		Port:               os.Getenv("PORT"),
		ExternalIceServers: externalIceServers,
	}
	core := NewCore()
	go core.run()
	upgrader := &websocket.Upgrader{CheckOrigin: checkOrigin(allowedOrigins)}
	wsHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serveWs(core, upgrader, cfg.ExternalIceServers, w, r)
	})

	srv := NewServer(cfg, wsHandler)

	httpServer := &http.Server{
		Addr:    net.JoinHostPort(cfg.Host, cfg.Port),
		Handler: srv,
	}

	fmt.Fprintf(stdout, "Signaling server starting on PORT :%s\n", cfg.Port)
	serveErr := make(chan error, 1)
	go func() {
		log.Printf("Listening on %s\n", httpServer.Addr)
		serveErr <- httpServer.ListenAndServe()
	}()

	select {
	case err := <-serveErr:
		return fmt.Errorf("error listening and serving: %w", err)
	case <-ctx.Done():
	}

	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelShutdown()

	// Shutdown does not close WebSocket connections, and it can wait for an unfinished request
	// until the deadline, so they are closed at the same time.
	var wg sync.WaitGroup
	wg.Go(func() {
		if err := core.shutdown(shutdownCtx); err != nil {
			fmt.Fprintf(stderr, "error closing WebSocket connections: %s\n", err)
		}
	})
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		fmt.Fprintf(stderr, "error shutting down http server: %s\n", err)
	}
	wg.Wait()
	return nil
}

func main() {
	ctx := context.Background()
	if err := run(ctx, os.Stdout, os.Stderr); err != nil {
		fmt.Fprintf(os.Stderr, "%s\n", err)
		os.Exit(1)
	}

}
