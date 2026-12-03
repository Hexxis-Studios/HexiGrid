# Source and dependency provenance

The owner requested this addon from the local standalone **Build simple password manager** task, Codex chat `01a0ad20-eba9-7bb3-bcd3-497f9dae7e3e`. The checked-in source manifest records each explicitly copied source file's SHA-256. The standalone checkout had no checked-in release revision or separate license notice at review; this snapshot is not a published upstream release. Root repository distribution terms and the owner's publication approval gate remain applicable. Separate standalone redistribution rights remain an owner review item.

## Embedded HexiGrid vault

The embedded vault runs in `lib/hexikeys-vault.mjs` with Node.js `node:crypto`. The Windows desktop package includes the Node.js license collection at `resources/runtime/LICENSE`, including the notice for its bundled OpenSSL. The `integrations/hexikeys` files included in the package are legacy source, build inputs, provenance and notices.

## Historical standalone executable

The standalone Windows build used Python 3.14.7, cryptography 50.0.2, CFFI 2.1.1 and PyInstaller 6.22.3. Pillow 12.3.0 generates the icon during builds. Verbatim installed license texts are under `notices/`. They cover Python's bundled license collection, cryptography's license selection and both full texts, CFFI, PyInstaller including its bootloader exception, and Pillow.

The local `dist/HexiKeys.exe` is outside the HexiGrid source allowlist and Windows installer. Its statically linked cryptographic dependencies, Python's Tcl/Tk/OpenSSL components, runtime hooks and notices still require reconciliation before any standalone binary distribution. HexiGrid release requires the owner's approval.
