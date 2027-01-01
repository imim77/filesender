package main

import (
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
)

func TestParseAllowedOrigins(t *testing.T) {
	valid := map[string][]string{
		"":                     nil,
		"https://example.com":  {"https://example.com:443"},
		"https://example.com/": {"https://example.com:443"},
		"https://Example.com/, http://localhost:5173,https://preview.example.com:8443": {
			"https://example.com:443", "http://localhost:5173", "https://preview.example.com:8443",
		},
		"http://127.0.0.1:4173":    {"http://127.0.0.1:4173"},
		"http://[0:0::1]:5173":     {"http://[::1]:5173"},
		"https://example.com:0443": {"https://example.com:443"},
	}
	for raw, want := range valid {
		got, err := parseAllowedOrigins(raw)
		if err != nil || !slices.Equal(got, want) {
			t.Errorf("parseAllowedOrigins(%q) = %q, %v; want %q", raw, got, err, want)
		}
	}

	for _, raw := range []string{
		" ",
		",",
		"https://example.com,",
		"example.com",
		"localhost:5173",
		"*",
		"https://*.example.com",
		"https://č.example.com",
		"ws://example.com",
		"https://",
		"https://:443",
		"https://example.com/app",
		"https://example.com?a=b",
		"https://example.com?",
		"https://example.com#a",
		"https://example.com#",
		"https://user:secret@example.com",
		"https://example.com:",
		"https://[::1]:",
		"http://[::1%25eth0]:5173",
		"https://example.com:0",
		"https://example.com:65536",
		"https://example.com https://other.example.com",
		"https://example.com,other",
	} {
		got, err := parseAllowedOrigins(raw)
		if err == nil {
			t.Errorf("parseAllowedOrigins(%q) = %q, want an error", raw, got)
		} else if strings.Contains(err.Error(), "secret") {
			t.Errorf("error contains credentials: %v", err)
		}
	}
}

func TestCheckOriginRejectsMultipleOriginHeaders(t *testing.T) {
	check := checkOrigin([]string{"https://example.com:443"})
	for _, headers := range [][]string{
		{"https://example.com", "https://evil.example"},
		{"https://example.com", "https://example.com"},
	} {
		req := &http.Request{Header: http.Header{"Origin": headers}}
		if check(req) {
			t.Errorf("checkOrigin accepted multiple Origin headers %q", headers)
		}
	}
}

func TestServerChecksOrigin(t *testing.T) {
	// A nil header is a client that is not a browser.
	origin := func(value string) http.Header { return http.Header{"Origin": {value}} }

	tests := []struct {
		name    string
		env     []string
		allowed []http.Header
		denied  []http.Header
	}{
		{
			name: "configured",
			env:  []string{"WEB_URL=https://example.com/, http://localhost:5173"},
			allowed: []http.Header{
				nil, origin("https://example.com"), origin("https://example.com:443"), origin("http://localhost:5173"),
			},
			denied: []http.Header{
				origin("http://example.com"), origin("https://example.com:8443"), origin("https://evil.example"),
				origin("https://example.com.evil.example"), origin("http://localhost:5174"), origin("null"), origin(""),
			},
		},
		{
			name:    "not configured",
			allowed: []http.Header{nil, origin("https://any.example")},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := startServerProcess(t, freeAddr(t), tt.env...)
			server.waitUntilReady(t)
			for _, header := range tt.allowed {
				conn, _, err := websocket.DefaultDialer.Dial(server.url, header)
				if err != nil {
					t.Errorf("%v was rejected: %v", header, err)
					continue
				}
				conn.Close()
			}
			for _, header := range tt.denied {
				conn, resp, err := websocket.DefaultDialer.Dial(server.url, header)
				if err == nil {
					conn.Close()
					t.Errorf("%v was accepted", header)
				} else if resp == nil || resp.StatusCode != http.StatusForbidden {
					t.Errorf("%v: got %v, want status 403", header, err)
				}
			}

			if err := server.cmd.Process.Signal(os.Interrupt); err != nil {
				t.Fatal(err)
			}
			server.wait(t)
			warned := strings.Contains(server.output.String(), "WEB_URL is not set")
			if want := len(tt.env) == 0; warned != want {
				t.Errorf("warning logged = %t, want %t:\n%s", warned, want, server.output)
			}
		})
	}
}

func TestServerRejectsInvalidWebURL(t *testing.T) {
	server := startServerProcess(t, freeAddr(t), "WEB_URL=example.com")
	if code := server.wait(t); code != 1 {
		t.Errorf("exit code = %d, want 1", code)
	}
	if output := server.output.String(); !strings.Contains(output, "invalid WEB_URL") {
		t.Errorf("server output does not explain the failure:\n%s", output)
	}
}
