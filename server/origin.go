package main

import (
	"cmp"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// parseAllowedOrigins reads a comma-separated list such as
// "https://example.com, http://localhost:5173". An empty value returns no origins.
func parseAllowedOrigins(raw string) ([]string, error) {
	if raw == "" {
		return nil, nil
	}

	var origins []string
	for entry := range strings.SplitSeq(raw, ",") {
		origin, err := normalizeOrigin(strings.TrimSpace(entry))
		if err != nil {
			return nil, fmt.Errorf("address %d: %w", len(origins)+1, err)
		}
		origins = append(origins, origin)
	}
	return origins, nil
}

// normalizeOrigin returns the scheme, host and port in a form that can be compared.
// Its errors do not repeat the input, which could contain credentials.
func normalizeOrigin(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", errors.New("not a valid URL")
	}
	// url.Parse returns the scheme in lower case.
	port := u.Port()
	switch u.Scheme {
	case "http":
		port = cmp.Or(port, "80")
	case "https":
		port = cmp.Or(port, "443")
	default:
		return "", errors.New("must start with http:// or https://")
	}
	if strings.HasSuffix(u.Host, ":") {
		return "", errors.New("invalid port")
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return "", errors.New("invalid port")
	}
	port = strconv.FormatUint(n, 10)
	if u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(raw, "#") {
		return "", errors.New("must contain only the scheme, host and port")
	}

	host := strings.ToLower(u.Hostname())
	if addr, err := netip.ParseAddr(host); err == nil {
		if addr.Zone() != "" {
			return "", errors.New("invalid host")
		}
		host = addr.String()
	} else if host == "" || strings.ContainsFunc(host, isInvalidHostRune) {
		// Browsers send international names as punycode, and wildcards are not supported.
		return "", errors.New("invalid host")
	}
	return u.Scheme + "://" + net.JoinHostPort(host, port), nil
}

func isInvalidHostRune(r rune) bool {
	return (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' && r != '.' && r != '_'
}

// checkOrigin accepts every origin when none are configured.
func checkOrigin(allowed []string) func(*http.Request) bool {
	return func(r *http.Request) bool {
		// Only browsers send Origin, and only they need this protection.
		if len(allowed) == 0 {
			return true
		}
		origins := r.Header.Values("Origin")
		if len(origins) == 0 {
			return true
		}
		if len(origins) != 1 {
			return false
		}
		origin, err := normalizeOrigin(origins[0])
		return err == nil && slices.Contains(allowed, origin)
	}
}
