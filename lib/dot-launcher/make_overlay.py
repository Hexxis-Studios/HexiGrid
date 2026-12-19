import json
import re
import sys
from pathlib import Path

source, upstream, out = (Path(x).resolve() for x in sys.argv[1:4])
hosts = sys.argv[4].lower().split(",")
if not hosts or len(set(hosts)) != len(hosts) or any(
    not re.fullmatch(r"derp[1-9][0-9]*[a-z0-9]*\.tailscale\.com", h) for h in hosts
):
    raise SystemExit("Supply an explicit set of permitted advertised Tailscale relay hostnames.")
out.mkdir()
replacements = {}

def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Pinned upstream source did not match: " + repr(old))
    return text.replace(old, new, 1)

def overlay(rel, output, transform):
    old = upstream / rel
    new = out / output
    new.write_text(transform(old.read_text()), encoding="utf-8")
    replacements[str(old)] = str(new)

def relay_config(s):
    s = replace(s, '\t"strconv"\n', '\t"strconv"\n\t"strings"\n')
    encoded = ", ".join(json.dumps(h) for h in hosts)
    return s + '''
// DotAllowedRelayHosts is a restriction, never a grant of cloud permission.
func DotAllowedRelayHosts() []string { return []string{''' + encoded + '''} }

func DotRelayHostAllowed(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, h := range DotAllowedRelayHosts() {
		if h == host { return true }
	}
	return false
}

func DotRestrictDERPMap(in *DERPMap) *DERPMap {
	if in == nil { return nil }
	out := in.Clone()
	for id, r := range out.Regions {
		if r == nil { delete(out.Regions,id); continue }
		r.Nodes = slices.DeleteFunc(r.Nodes, func(n *DERPNode) bool {
			return n == nil || !DotRelayHostAllowed(n.HostName) ||
				(n.DERPPort != 0 && n.DERPPort != 443) || n.InsecureForTests || n.IsTestNode() ||
				(n.CertName != "" && !strings.EqualFold(n.HostName,n.CertName))
		})
		if len(r.Nodes)==0 { delete(out.Regions,id) }
	}
	if out.HomeParams != nil {
		for id := range out.HomeParams.RegionScore {
			if _, ok := out.Regions[id]; !ok { delete(out.HomeParams.RegionScore,id) }
		}
	}
	return out
}
'''

def relay_transport(_):
    s = (source / "derp_seed.go.txt").read_text()
    s = replace(s, '\t"net"\n', '\t"net"\n\t"net/http"\n')
    s = replace(s, '\t"tailscale.com/net/wsconn"\n',
                '\t"tailscale.com/net/wsconn"\n\t"tailscale.com/tailcfg"\n')
    s = replace(s, 'var dotDERPDenied atomic.Bool', '''
var dotDERPDenied atomic.Bool
func DotDERPPolicyDenied() bool { return dotDERPDenied.Load() }''')
    marker = '\tlog.Printf("DERP WSS selected relay host: %s", host)'
    s = replace(s, marker, '''
	if !tailcfg.DotRelayHostAllowed(host) || (u.Port() != "" && u.Port() != "443") {
		return nil, fmt.Errorf("DERP destination not in this client's candidate list; refused before dialing")
	}
	transport, ok := http.DefaultTransport.(*http.Transport)
	if !ok || transport.Proxy == nil ||
		(transport.TLSClientConfig != nil && (transport.TLSClientConfig.InsecureSkipVerify || transport.TLSClientConfig.RootCAs != nil)) {
		return nil, fmt.Errorf("default verified TLS and platform proxy unavailable; refused before dialing")
	}
	proxy, err := transport.Proxy(&http.Request{URL: &url.URL{Scheme:"https", Host:u.Host}})
	if err != nil || proxy == nil {
		return nil, fmt.Errorf("platform proxy not selected; refused before dialing")
	}
	client := &http.Client{Transport:transport, CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}
''' + marker)
    s = replace(s, '\t\tSubprotocols: []string{"derp"},', '\t\tHTTPClient: client,\n\t\tSubprotocols: []string{"derp"},')
    s = replace(s, '\t\t\ttext := err.Error()', '''
			lower := strings.ToLower(err.Error())
			target := "https://" + host + ":443"
            if strings.Contains(lower, "network access to "+fmt.Sprintf("%q",target)+" was blocked by policy") {
                excludeRelay(host)
            } else if strings.Contains(lower,"blocked by policy") || strings.Contains(lower,"permission denied") ||
				(strings.Contains(lower,"proxy") && strings.Contains(lower,"forbidden")) {
				dotDERPDenied.Store(true)
			}
			text := err.Error()''')
    return s

overlay("tailcfg/derpmap.go", "derpmap.go", relay_config)
overlay("control/controlclient/map.go", "control_map.go", lambda s: replace(s,
    "\t\tms.lastDERPMap = dm", "\t\tms.lastDERPMap = tailcfg.DotRestrictDERPMap(dm)"))
overlay("net/dnsfallback/dnsfallback.go", "dnsfallback.go", lambda s: replace(s,
    "func GetDERPMap() *tailcfg.DERPMap {",
    "func GetDERPMap() (out *tailcfg.DERPMap) {\n\tdefer func() { out = tailcfg.DotRestrictDERPMap(out) }()"))
overlay("control/controlhttp/client.go", "control_transport.go",
        lambda _: (source / "control_wss_overlay.go.txt").read_text())
overlay("derp/derphttp/websocket.go", "relay_transport.go", relay_transport)
(out.parent / "overlay.json").write_text(json.dumps({"Replace":replacements}), encoding="utf-8")
