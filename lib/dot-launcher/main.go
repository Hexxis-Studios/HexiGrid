package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"tailscale.com/control/controlhttp"
	"tailscale.com/derp/derphttp"
	"tailscale.com/feature/buildfeatures"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

type options struct {
	state, device, home, bundle, origin string
	first, stage, offline               bool
	args                                []string
}

func main() {
	syscall.Umask(0077)
	var o options
	flag.StringVar(&o.state, "state", "", "absolute private persistent Tailscale state directory")
	flag.StringVar(&o.device, "device", "", "unique stable name of this Dot's device")
	flag.StringVar(&o.home, "home", "", "absolute private persistent Link HOME")
	flag.StringVar(&o.bundle, "bundle", "", "absolute directory for the verified Link bundle")
	flag.StringVar(&o.origin, "origin", "", "approved HTTPS origin with no path or port")
	flag.BoolVar(&o.first, "first-login", false, "allow one interactive sign-in for a new device")
	flag.BoolVar(&o.stage, "stage-bundle", false, "verify and save the served bundle, without running it")
	flag.BoolVar(&o.offline, "offline-self-check", false, "test relay selection without starting Tailscale")
	flag.Parse()
	o.args = flag.Args()
	if o.offline {
		if err := selfcheck(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, deadline := context.WithTimeout(ctx, 20*time.Minute)
	defer deadline()
	if err := run(ctx, o); err != nil {
		fmt.Fprintln(os.Stderr, sanitized(err.Error()))
		os.Exit(1)
	}
}

func privateDir(p string) error {
	if p == "" || !filepath.IsAbs(p) || filepath.Clean(p) != p {
		return errors.New("a clean absolute private directory is required")
	}
	resolved, e := filepath.EvalSymlinks(p)
	if e != nil || resolved != p {
		return errors.New("private directory missing or has symlink components")
	}
	m, e := os.Lstat(p)
	if e != nil || !m.IsDir() || m.Mode().Perm() != 0700 {
		return errors.New("expected an existing private 0700 directory")
	}
	if st, ok := m.Sys().(*syscall.Stat_t); !ok || st.Uid != uint32(os.Getuid()) {
		return errors.New("private directory not owned by this user")
	}
	return nil
}

func privateFile(p string) error {
	m, e := os.Lstat(p)
	if e != nil || !m.Mode().IsRegular() || m.Mode().Perm()&0077 != 0 {
		return errors.New("expected an owner-only regular file")
	}
	if st, ok := m.Sys().(*syscall.Stat_t); !ok || st.Uid != uint32(os.Getuid()) {
		return errors.New("file not owned by this user")
	}
	return nil
}

func requireProxy() error {
	t, ok := http.DefaultTransport.(*http.Transport)
	if !ok || t.Proxy == nil || (t.TLSClientConfig != nil && (t.TLSClientConfig.InsecureSkipVerify || t.TLSClientConfig.RootCAs != nil)) {
		return errors.New("expected the existing default verified TLS and platform proxy transport")
	}
	proxy, e := t.Proxy(&http.Request{URL: &url.URL{Scheme: "https", Host: "controlplane.tailscale.com"}})
	if e != nil || proxy == nil {
		return errors.New("platform proxy not selected; no direct connection attempted")
	}
	return nil
}

func run(ctx context.Context, o options) error {
	if buildfeatures.HasLogTail {
		return errors.New("build must omit diagnostic uploads")
	}
	if !regexp.MustCompile("^hexigrid-dot-[a-z0-9][a-z0-9-]{0,48}$").MatchString(o.device) {
		return errors.New("choose one unique stable hexigrid-dot-* device name")
	}
	if err := privateDir(o.state); err != nil {
		return fmt.Errorf("Tailscale state: %w", err)
	}
	if err := privateDir(o.home); err != nil {
		return fmt.Errorf("Link HOME: %w", err)
	}
	if o.state == o.home || (o.bundle != "" && (o.bundle == o.state || o.bundle == o.home)) {
		return errors.New("state, HOME and bundle must be separate")
	}
	u, e := url.Parse(o.origin)
	if e != nil || u.Scheme != "https" || !strings.HasSuffix(u.Hostname(), ".ts.net") || u.Port() != "" ||
		u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.Host != u.Hostname() {
		return errors.New("use only the exact owner-approved HTTPS HexiGrid origin")
	}
	if o.stage && len(o.args) > 0 {
		return errors.New("stage the bundle separately before running its reviewed client")
	}
	if o.stage || len(o.args) > 0 {
		if err := privateDir(o.bundle); err != nil {
			return fmt.Errorf("bundle: %w", err)
		}
	}
	if len(o.args) > 0 {
		if o.first {
			return errors.New("complete Tailscale sign-in before running a Link command")
		}
		if err := verifyLocalBundle(o.bundle); err != nil {
			return err
		}
	}
	stateFile := filepath.Join(o.state, "tailscaled.state")
	if _, e := os.Lstat(stateFile); os.IsNotExist(e) {
		if !o.first {
			return errors.New("saved Tailscale state is missing; no login or device replacement attempted")
		}
	} else if e != nil {
		return errors.New("cannot check the saved Tailscale state")
	} else if err := privateFile(stateFile); err != nil {
		return fmt.Errorf("Tailscale state: %w", err)
	}
	lock, e := os.OpenFile(filepath.Join(o.state, ".launcher.lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if e != nil {
		return errors.New("could not open the private state lock")
	}
	defer lock.Close()
	if e := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return errors.New("this device is already running; reuse its session")
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)

	// Crucial: the exact interface helper from the tested launcher runs before
	// any tsnet startup call, including LocalClient, which can start the server.
	if e := requireProxy(); e != nil {
		return e
	}
	if e := observeInterface(ctx); e != nil {
		return fmt.Errorf("control/interface preflight: %w", e)
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	go func() {
		t := time.NewTicker(50 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if derphttp.DotDERPPolicyDenied() {
					cancel(errors.New("relay access denied or configured candidates exhausted"))
					return
				}
			}
		}
	}()
	logf := func(string, ...any) {}
	s := &tsnet.Server{Dir: o.state, Hostname: o.device, Store: nil, Ephemeral: false, UserLogf: logf, Logf: logf}
	if err := s.Start(); err != nil {
		return fmt.Errorf("Server.Start: %w", err)
	}
	defer s.Close()
	lc, err := s.LocalClient()
	if err != nil {
		return fmt.Errorf("Server.LocalClient: %w", err)
	}
	last, shown := "", ""
	requested := false
	loginWait, cancelWait := context.WithTimeout(ctx, 10*time.Minute)
	defer cancelWait()
waitLoop:
	for {
		up, fail := controlhttp.DotWSSResult()
		if fail != "" {
			return errors.New(fail)
		}
		st, e := lc.StatusWithoutPeers(loginWait)
		if e != nil {
			return fmt.Errorf("StatusWithoutPeers: %w", e)
		}
		if st.BackendState != last {
			last = st.BackendState
			fmt.Println("BackendState=" + last)
		}
		if last == "Running" {
			if !up {
				return errors.New("Running without the expected verified control WebSocket")
			}
			break waitLoop
		}
		if last == "NeedsLogin" || st.AuthURL != "" {
			if !o.first {
				return errors.New("saved device needs authorization; no fresh login attempted")
			}
			if st.AuthURL != "" && st.AuthURL != shown {
				a, e := url.Parse(st.AuthURL)
				if e != nil || a.Scheme != "https" || a.Host != "login.tailscale.com" || a.User != nil || a.Path == "" {
					return errors.New("unexpected Tailscale authorization URL; not displayed")
				}
				shown = st.AuthURL
				fmt.Println("Share only in the owner's private chat. Approve " + o.device + " at: " + shown)
			} else if st.AuthURL == "" && !requested {
				requested = true
				if e := lc.StartLoginInteractive(loginWait); e != nil {
					return fmt.Errorf("StartLoginInteractive: %w", e)
				}
			}
		}
		select {
		case <-loginWait.Done():
			return context.Cause(loginWait)
		case <-time.After(time.Second):
		}
	}
	fmt.Println("Verified control WSS; saved Tailscale device is Running.")
	fetch, closeClient := makeFetcher(s, u)
	defer closeClient()
	b, e := fetch(ctx, "/agent-link/v1/health", 1<<20)
	if e != nil {
		return fmt.Errorf("private HexiGrid health: %w", e)
	}
	var h struct {
		OK      bool
		Service string
	}
	if json.Unmarshal(b, &h) != nil || !h.OK || h.Service != "hexigrid-link" {
		return errors.New("private health returned unexpected JSON")
	}
	fmt.Println("Private HexiGrid health verified over HTTPS.")
	if o.stage {
		b, e = fetch(ctx, "/agent-link/skill", 16<<20)
		if e != nil {
			return fmt.Errorf("private Link bundle: %w", e)
		}
		return stageBundle(o.bundle, b)
	}
	if len(o.args) > 0 {
		return linkCommand(ctx, s, o)
	}
	return nil
}

func makeFetcher(s *tsnet.Server, u *url.URL) (func(context.Context, string, int64) ([]byte, error), func()) {
	t := &http.Transport{TLSHandshakeTimeout: 15 * time.Second, DialContext: func(ctx context.Context, n, a string) (net.Conn, error) {
		if n != "tcp" || a != net.JoinHostPort(u.Hostname(), "443") {
			return nil, errors.New("unexpected HTTPS destination")
		}
		return s.Dial(ctx, n, a)
	}}
	c := &http.Client{Transport: t, Timeout: 35 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return func(ctx context.Context, p string, limit int64) ([]byte, error) {
		q, e := http.NewRequestWithContext(ctx, http.MethodGet, u.String()+p, nil)
		if e != nil {
			return nil, e
		}
		r, e := c.Do(q)
		if e != nil {
			return nil, e
		}
		defer r.Body.Close()
		if r.StatusCode != 200 || r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
			return nil, fmt.Errorf("HTTP %d or missing verified TLS", r.StatusCode)
		}
		b, e := io.ReadAll(io.LimitReader(r.Body, limit+1))
		if int64(len(b)) > limit {
			return nil, errors.New("response exceeds permitted size")
		}
		return b, e
	}, t.CloseIdleConnections
}

const indexName = ".hexigrid-verified-bundle.json"

type bundleIndex struct{ Hashes map[string]string }

func validPath(p string) bool {
	return p != "" && p != indexName && !path.IsAbs(p) && p == path.Clean(p) && p != "." && p != ".." && !strings.HasPrefix(p, "../") && !strings.ContainsAny(p, "\\\x00")
}

func stageBundle(dest string, b []byte) error {
	n, e := os.ReadDir(dest)
	if e != nil || len(n) != 0 {
		return errors.New("staging requires an empty private bundle directory; existing bundle not replaced")
	}
	var bundle struct {
		Version any
		Files   []struct{ Path, SHA256, Content string }
	}
	if json.Unmarshal(b, &bundle) != nil || len(bundle.Files) == 0 || len(bundle.Files) > 100 {
		return errors.New("invalid bundle manifest")
	}
	idx := bundleIndex{Hashes: map[string]string{}}
	for _, f := range bundle.Files {
		p := f.Path
		if !validPath(p) || idx.Hashes[p] != "" {
			return errors.New("invalid or duplicate bundle path")
		}
		s := fmt.Sprintf("%x", sha256.Sum256([]byte(f.Content)))
		if s != strings.ToLower(f.SHA256) {
			return errors.New("bundle SHA-256 mismatch")
		}
		idx.Hashes[p] = s
	}
	if idx.Hashes["scripts/link_client.py"] == "" || idx.Hashes["scripts/dot_transport.py"] == "" {
		return errors.New("bundle missing the Link client or Dot transport")
	}
	tmp, e := os.MkdirTemp(dest, ".incoming-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	for _, f := range bundle.Files {
		p := filepath.Join(tmp, filepath.FromSlash(f.Path))
		if e := os.MkdirAll(filepath.Dir(p), 0700); e != nil {
			return e
		}
		if e := os.WriteFile(p, []byte(f.Content), 0600); e != nil {
			return e
		}
	}
	a, e := os.ReadDir(tmp)
	if e != nil {
		return e
	}
	for _, item := range a {
		if e := os.Rename(filepath.Join(tmp, item.Name()), filepath.Join(dest, item.Name())); e != nil {
			return e
		}
	}
	data, e := json.Marshal(idx)
	if e != nil {
		return e
	}
	if e = os.WriteFile(filepath.Join(dest, indexName), data, 0600); e != nil {
		return e
	}
	fmt.Printf("Verified %d bundle hashes; staged files only. No bundle code executed.\n", len(idx.Hashes))
	return nil
}

func verifyLocalBundle(dest string) error {
	p := filepath.Join(dest, indexName)
	if err := privateFile(p); err != nil {
		return errors.New("stage and review the bundle before running its client")
	}
	b, e := os.ReadFile(p)
	if e != nil {
		return e
	}
	var idx bundleIndex
	if json.Unmarshal(b, &idx) != nil || idx.Hashes["scripts/link_client.py"] == "" || idx.Hashes["scripts/dot_transport.py"] == "" {
		return errors.New("invalid saved bundle index")
	}
	files := 0
	e = filepath.WalkDir(dest, func(p string, entry os.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if entry.IsDir() {
			return privateDir(p)
		}
		if e := privateFile(p); e != nil {
			return e
		}
		rel, e := filepath.Rel(dest, p)
		if e != nil {
			return e
		}
		rel = filepath.ToSlash(rel)
		if rel == indexName {
			return nil
		}
		if !validPath(rel) || idx.Hashes[rel] == "" {
			return errors.New("bundle contains an unexpected file")
		}
		b, e := os.ReadFile(p)
		if e != nil {
			return e
		}
		if idx.Hashes[rel] != fmt.Sprintf("%x", sha256.Sum256(b)) {
			return errors.New("saved bundle checksum changed")
		}
		files++
		return nil
	})
	if e != nil {
		return e
	}
	if files != len(idx.Hashes) {
		return errors.New("saved bundle is incomplete")
	}
	return nil
}

func linkCommand(ctx context.Context, s *tsnet.Server, o options) error {
	// The verified Link CLI parses commands. The host enforces the saved grants.
	for _, arg := range o.args {
		if strings.HasPrefix(arg, "--inv") {
			return errors.New("pass the invitation through private stdin, not as an argument")
		}
	}
	if derphttp.DotDERPPolicyDenied() {
		return errors.New("relay denied; Link was not started")
	}
	addr, cred, _, e := s.Loopback()
	if e != nil {
		return fmt.Errorf("Server.Loopback: %w", e)
	}
	host, _, e := net.SplitHostPort(addr)
	if ip := net.ParseIP(host); e != nil || ip == nil || !ip.IsLoopback() || cred == "" {
		return errors.New("expected the private authenticated loopback")
	}
	py, e := exec.LookPath("python3")
	if e != nil {
		return errors.New("python3 is required")
	}
	cmd := exec.CommandContext(ctx, py, append([]string{"-B", "scripts/link_client.py"}, o.args...)...)
	cmd.Dir = o.bundle
	cmd.Env = []string{"HOME=" + o.home, "PATH=" + os.Getenv("PATH"), "PYTHONUTF8=1", "PYTHONDONTWRITEBYTECODE=1",
		"HEXIGRID_DOT_ORIGIN=" + o.origin, "HEXIGRID_DOT_LOOPBACK=" + addr, "HEXIGRID_DOT_PROXY_CRED=" + cred}
	if helper := os.Getenv("HEXIGRID_LINK_SECRET_COMMAND"); helper != "" {
		cmd.Env = append(cmd.Env, "HEXIGRID_LINK_SECRET_COMMAND="+helper)
	}
	// A Go health check does not verify the Python SOCKS/HTTP response lifecycle.
	health := exec.CommandContext(ctx, py, "-B", "-c", pythonHealth)
	health.Dir = cmd.Dir
	health.Env = cmd.Env
	health.Stdout = os.Stdout
	health.Stderr = os.Stderr
	if err := health.Run(); err != nil {
		return fmt.Errorf("Python Dot transport health: %w", err)
	}
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	if err != nil {
		return fmt.Errorf("signed Link command: %w", err)
	}
	return nil
}

func selfcheck() error {
	h := tailcfg.DotAllowedRelayHosts()
	if len(h) == 0 {
		return errors.New("no relay candidates configured")
	}
	r := &tailcfg.DERPRegion{Nodes: []*tailcfg.DERPNode{{HostName: h[0]}, {HostName: "excluded.invalid"}, nil, {HostName: h[0], DERPPort: 444}}}
	m := &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: r, 2: {Nodes: []*tailcfg.DERPNode{{HostName: "empty.invalid"}}}}}
	f := tailcfg.DotRestrictDERPMap(m)
	if len(f.Regions) != 1 || len(f.Regions[1].Nodes) != 1 || f.Regions[1].Nodes[0].HostName != h[0] ||
		len(m.Regions) != 2 || len(r.Nodes) != 4 || f.Regions[1].Nodes[0] == r.Nodes[0] {
		return errors.New("relay filter failed")
	}
	fmt.Println("Offline relay filter passed. No Tailscale client or network connection started.")
	return nil
}

const pythonHealth = `import json, os, sys, urllib.request
sys.path.insert(0, "scripts")
from dot_transport import open_request
try:
    req=urllib.request.Request(os.environ["HEXIGRID_DOT_ORIGIN"]+"/agent-link/v1/health")
    with open_request(req,timeout=20) as response:
        raw=response.read(1048577)
    if not 0<len(raw)<=1048576:
        raise ValueError("empty or oversized health body")
    data=json.loads(raw)
    if data.get("ok") is not True or data.get("service")!="hexigrid-link":
        raise ValueError("unexpected health JSON")
except Exception as e:
    print("Python health did not return complete expected JSON ("+type(e).__name__+").",file=sys.stderr)
    raise SystemExit(1)
print("Python Dot transport health verified.")
`
