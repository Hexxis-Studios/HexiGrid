# Private network access

## Use Tailscale

1. Sign in to Tailscale on the Windows host and join its tailnet from the device or agent runtime that will connect.
2. Open **Connections → Tools & destinations → Tailscale** in HexiGrid.
3. Choose **Open private Tailnet link**. Use the private HTTPS address shown in that section. A browser user still signs in to HexiGrid. An agent needs its own signed Link invitation.
4. When you no longer need the route, use **Close private Tailnet link**. To revoke a particular agent, remove its Link under **Connections → External agents → Paired agents**.

The host stays bound to loopback. Tailscale Serve makes that local service reachable to authorized devices on the tailnet. If Serve already points to a different service, HexiGrid reports the conflict. Public tunnels are disabled for this path.

## Advanced option for a private LAN

HexiGrid keeps ordinary desktop use on `http://127.0.0.1` because loopback traffic never leaves the computer. Network mode is different: it exposes the local service to other devices, so HexiGrid refuses to start it without HTTPS.

## Certificate requirements

Use a certificate that:

- is trusted by every device that will open HexiGrid;
- includes the exact local DNS name or IP address used in the browser;
- has a private key readable only by the operating-system account running HexiGrid;
- is renewed before it expires.

A certificate created by a private home certificate authority is a no-cost option. Install only that authority's public certificate on each device. Never copy the server private key to a phone or tablet.

## PFX configuration

```powershell
$env:HEXIGRID_TLS_PFX = "C:\private\hexigrid-lan.pfx"
$env:HEXIGRID_TLS_PASSPHRASE = Read-Host "Certificate passphrase"
.\Start-Control-Room.ps1 -Network
```

## PEM configuration

```powershell
$env:HEXIGRID_TLS_CERT = "C:\private\hexigrid-lan.crt"
$env:HEXIGRID_TLS_KEY = "C:\private\hexigrid-lan.key"
$env:HEXIGRID_TLS_PASSPHRASE = Read-Host "Private-key passphrase"
.\Start-Control-Room.ps1 -Network
```

The passphrase exists only in the server process environment. Certificate files and passphrases are excluded by the repository ignore rules and must never be placed inside a public repository.

After startup, open **Connections → Accounts & devices** on the host and use the address and pairing instructions for its LAN mode. If a device reports a certificate warning, use a certificate trusted by that device.

Network mode sets session, pairing, OAuth, and anti-forgery cookies with the `Secure` attribute and sends HTTP Strict Transport Security. Closing HexiGrid invalidates its in-memory sessions and pairing token.
