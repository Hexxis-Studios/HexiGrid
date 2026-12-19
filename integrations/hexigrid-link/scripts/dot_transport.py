"""HTTPS over tailscale.com/tsnet Server.Loopback (v1.106.5, BSD-3-Clause)."""
import http.client
import io
import ipaddress
import os
import socket
import ssl
import urllib.error
import urllib.parse


def _connect(sock, host, port, password):
    # RFC 1928 / 1929. Only authenticated SOCKS, with private DNS resolved by tsnet.
    with sock.makefile("rb", buffering=0) as raw:
        def read(n):
            data = bytearray()
            while len(data) < n:
                chunk = raw.read(n - len(data))
                if not chunk:
                    raise ConnectionError("Dot proxy closed during negotiation")
                data.extend(chunk)
            return bytes(data)
        sock.sendall(bytes([5, 1, 2]))
        if read(2) != bytes([5, 2]):
            raise PermissionError("Dot proxy requires authenticated SOCKS5")
        sock.sendall(b"\x01\x05tsnet" + bytes([len(password)]) + password)
        if read(2) != bytes([1, 0]):
            raise PermissionError("Dot proxy authentication failed")
        name = host.encode("idna")
        sock.sendall(bytes([5, 1, 0, 3, len(name)]) + name + port.to_bytes(2, "big"))
        version, status, reserved, kind = read(4)
        if version == 5 and status == 2:
            raise PermissionError("Dot proxy policy denied the paired host")
        if (version, status, reserved) != (5, 0, 0) or kind not in (1, 3, 4):
            raise ConnectionError("Dot proxy could not reach the paired host")
        read(({1: 4, 4: 16}[kind] if kind != 3 else read(1)[0]) + 2)


def read_link_response(conn, url):
    # Closing a keep-alive connection discards its pending HTTPResponse.
    with conn.getresponse() as response:
        body = io.BytesIO(response.read())
        if not 200 <= response.status < 300:
            raise urllib.error.HTTPError(url, response.status, response.reason, response.headers, body)
        return body


def open_request(req, timeout):
    target = urllib.parse.urlsplit(req.full_url)
    origin = os.environ.get("HEXIGRID_DOT_ORIGIN", "")
    if (target.scheme != "https" or target.username is not None or
            not target.hostname or not target.hostname.endswith(".ts.net") or
            origin != "https://" + target.netloc or not target.path.startswith("/agent-link/")):
        raise RuntimeError("Dot requests require the exact paired Tailscale HTTPS origin")
    address = urllib.parse.urlsplit("//" + os.environ["HEXIGRID_DOT_LOOPBACK"])
    if not address.port or not ipaddress.ip_address(address.hostname).is_loopback:
        raise RuntimeError("Dot proxy must be on loopback")
    password = os.environ.get("HEXIGRID_DOT_PROXY_CRED", "").encode()
    if not 1 <= len(password) <= 255:
        raise RuntimeError("Missing Dot proxy session credential")
    port = target.port or 443
    context = ssl.create_default_context(cafile="/etc/ssl/certs/ca-certificates.crt")
    conn = http.client.HTTPSConnection(target.hostname, port, timeout=timeout, context=context)
    try:
        with socket.create_connection((address.hostname, address.port), timeout) as sock:
            _connect(sock, target.hostname, port, password)
            conn.sock = context.wrap_socket(sock, server_hostname=target.hostname)
            conn.request(req.get_method(), req.selector, req.data, dict(req.header_items()))
            return read_link_response(conn, req.full_url)
    finally:
        conn.close()
