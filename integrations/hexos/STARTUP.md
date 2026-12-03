# HexOS startup

Plymouth draws the icosahedron assembling above the HexOS wordmark, with the heartbeat below it on black. It sizes the composition from Plymouth's current display dimensions and advances at about 30 FPS. `export-splash.mjs` produces the shared animation artwork for Plymouth and HexiGrid's guest-start viewer. The viewer defaults to 30 FPS, offers an interpolated 60 FPS option, and can fit the guest screen to its own window or show the guest's existing pixel resolution at 1:1. The lock and sign-in screens remain responsive to their own WebKit window dimensions and reuse the reference artwork and Appearance panel.

LightDM 1.30 (GPL-3.0, Ubuntu Noble package `1.30.0-0ubuntu14`) still authenticates users and starts LXDE. The greeter calls its bundled GObject interface through Ubuntu's `gir1.2-lightdm-1` package. It sends credentials only to native LightDM, or to the existing first-account provisioning process during initial setup. If the custom greeter fails to initialize for an existing profile, the themed GTK greeter remains the fallback.

The lock screen remembers its own Appearance settings. Signed-in profiles keep their desktop Appearance settings separately. The early Plymouth assets stay fixed.

Authentication hands off directly to the desktop session without the extra progress overlay. The user session still initializes after authentication. Browser tabs restore on demand and the native desktop suspends animated backdrop work while its window is inactive.

Guest-local agent tools ship with `/opt/hexos/AGENT-SKILL.md`. The CLI uses the guest's Ubuntu Noble Bubblewrap package (0.9.0, LGPL-2.0-or-later) for its isolated command workspace. The browser control socket lives in the signed-in guest user's private runtime directory. This is local guest tooling. A remote HexiGrid Link alone does not provide a shell or access to the guest browser session.

Upstream: [LightDM](https://github.com/ubuntu/lightdm), [Ubuntu GObject bindings](https://packages.ubuntu.com/noble/gir1.2-lightdm-1), and [Bubblewrap](https://github.com/containers/bubblewrap/tree/v0.9.0).
