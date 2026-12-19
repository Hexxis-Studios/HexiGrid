# Private network access

## Use Tailscale

1. Open **Connections → Tools & destinations → Tailscale** in HexiGrid. If Tailscale is missing, **Get Tailscale** opens the [official download](https://tailscale.com/download). Install it and sign in on this PC.
2. HexiGrid checks Tailscale and opens the private link when the PC is connected. Follow any approval shown by HexiGrid. Choose **Check Tailscale** if you just installed or signed in and the status hasn’t updated.
3. The other device or agent runtime joins the same tailnet. A browser user signs in to HexiGrid at the private HTTPS address. To pair an agent, use **Continue to pairing** and share its invitation.
4. **Close private link** keeps the link off until you choose **Open private link**. To revoke a particular agent, remove its Link under **Connections → External agents → Paired agents**.

**Windows cannot find the private address.** Open the up arrow near the clock. Hold Shift and right-click the Tailscale icon. Make sure **Use Tailscale DNS** is checked. Return to HexiGrid and choose **Check Tailscale**. When **Private HTTPS** appears, keep using the existing pairing. If the lookup still fails, ask the network owner to check [MagicDNS](https://tailscale.com/docs/features/magicdns) in the Tailscale admin console under **DNS**.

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
