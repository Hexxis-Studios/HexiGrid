package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"regexp"
	"sync/atomic"
	"time"

	"tailscale.com/net/netmon"
)

var urls = regexp.MustCompile(`https?://[^\s<>"']+`)
var ipports = regexp.MustCompile(`(?:\[[0-9a-fA-F:]+\]|[0-9]{1,3}(?:\.[0-9]{1,3}){3}):[0-9]+`)

func sanitized(s string) string {
	s = urls.ReplaceAllStringFunc(s, func(raw string) string {
		u, e := url.Parse(raw)
		if e == nil && u.Scheme == "https" && u.Host == "controlplane.tailscale.com" && u.User == nil && u.RawQuery == "" && u.Fragment == "" && (u.Path == "/key" || u.Path == "/ts2021") {
			return raw
		}
		return "[URL redacted]"
	})
	return ipports.ReplaceAllString(s, "[address redacted]")
}

func observeInterface(ctx context.Context) error {
	var local atomic.Pointer[net.TCPAddr]
	trace := &httptrace.ClientTrace{GotConn: func(i httptrace.GotConnInfo) {
		if a, ok := i.Conn.LocalAddr().(*net.TCPAddr); ok {
			local.Store(a)
		}
	}}
	req, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), http.MethodGet, "https://controlplane.tailscale.com/key", nil)
	if err != nil {
		return err
	}
	// Keep Go's default TLS verification and the platform's configured proxy.
	client := &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	fmt.Printf("Control HTTPS GET status=%d\n", resp.StatusCode)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("control HTTPS GET: %s", resp.Status)
	}
	// The native cloud can deny interface enumeration. Do not attempt it.
	a := local.Load()
	if a == nil || a.IP == nil || a.IP.IsUnspecified() || a.IP.IsMulticast() {
		return errors.New("no usable local address observed on the permitted HTTPS connection")
	}
	ip := a.IP.To16()
	if v4 := a.IP.To4(); v4 != nil {
		ip = v4
	}
	flags := net.FlagUp
	if ip.IsLoopback() {
		flags |= net.FlagLoopback
	}
	addr := &net.IPNet{IP: ip, Mask: net.CIDRMask(len(ip)*8, len(ip)*8)}
	netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
		return []netmon.Interface{{Interface: &net.Interface{Flags: flags}, AltAddrs: []net.Addr{addr}}}, nil
	})
	fmt.Printf("Network interfaces: supported getter with observed local address; loopback=%t\n", ip.IsLoopback())
	return nil
}
