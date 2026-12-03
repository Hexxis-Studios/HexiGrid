#!/bin/sh
# Create standalone local Linux packages from the same application used in HexOS.
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$source_dir/../../.." && pwd)
version=${1:-0.1.0}
output=${2:-"$repo_root/releases/hexos-browser"}
dpkg --validate-version "$version"
case "$version" in
  *[!A-Za-z0-9.+~-]*) printf '%s\n' 'Use a package version without an epoch.' >&2; exit 1 ;;
esac

work=$(mktemp -d "${TMPDIR:-/tmp}/hexos-browser-package.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
appdir="$work/HexOSBrowser.AppDir"
browser="$appdir/opt/hexos/browser"
desktop="$appdir/usr/share/applications/hexos-browser.desktop"
icon="$appdir/usr/share/icons/hicolor/512x512/apps/hexos-browser.png"
license_dir="$appdir/usr/share/doc/hexos-browser"
mkdir -p "$(dirname "$desktop")" "$(dirname "$icon")" "$appdir/usr/bin" "$license_dir"
python3 "$source_dir/prepare-browser.py" "$source_dir" "$browser"
sh "$source_dir/stage-runtime.sh" "$browser"
chmod 0755 "$browser/launch"
cp "$repo_root/public/icon-512.png" "$icon"
cp "$repo_root/LICENSE.md" "$license_dir/copyright"
cp "$source_dir/UPSTREAM.md" "$license_dir/upstream.md"
ln -s ../../opt/hexos/browser/launch "$appdir/usr/bin/hexos-browser"
cat > "$desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=HexOS Browser
Comment=Browse the web with separate local profiles
Exec=hexos-browser
Icon=hexos-browser
Terminal=false
Categories=Network;WebBrowser;
DESKTOP
desktop-file-validate "$desktop"

mkdir "$appdir/DEBIAN"
cat > "$appdir/DEBIAN/control" <<CONTROL
Package: hexos-browser
Version: $version
Section: web
Priority: optional
Architecture: amd64
Maintainer: Hexxis Studios
Depends: libc6 (>= 2.31), libasound2t64 | libasound2, libatk1.0-0t64 | libatk1.0-0, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, libcairo2, libcups2t64 | libcups2, libdbus-1-3, libdrm2, libexpat1, libgbm1, libglib2.0-0t64 | libglib2.0-0, libgtk-3-0t64 | libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libsecret-1-0, libstdc++6, libx11-6, libx11-xcb1, libxcb1, libxcb-dri3-0, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2, ca-certificates, xdg-utils
Recommends: gnome-keyring | keepassxc
Description: HexOS web browser with separate local profiles
 The HexOS desktop browser runs standalone with its bundled Electron runtime.
CONTROL
deb_name="hexos-browser_${version}_amd64.deb"
chmod 4755 "$browser/chrome-sandbox"
DPKG_DEB_THREADS_MAX=2 dpkg-deb --root-owner-group -Zzstd --build "$appdir" "$work/$deb_name"
dpkg-deb --info "$work/$deb_name"
mv "$appdir/DEBIAN" "$work/debian-metadata"
chmod 0755 "$browser/chrome-sandbox"

tool="$work/appimagetool"
runtime="$work/appimage-runtime"
curl --fail --location --silent --show-error --retry 3 --output "$tool" \
  'https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage'
printf '%s  %s\n' ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0 "$tool" | sha256sum --check --status
curl --fail --location --silent --show-error --retry 3 --output "$runtime" \
  'https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64'
printf '%s  %s\n' 2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d "$runtime" | sha256sum --check --status
curl --fail --location --silent --show-error --retry 3 --output "$license_dir/appimage-runtime-license" \
  'https://raw.githubusercontent.com/AppImage/type2-runtime/20251108/LICENSE'
chmod 0755 "$tool"
ln -s opt/hexos/browser/launch "$appdir/AppRun"
ln -s usr/share/applications/hexos-browser.desktop "$appdir/hexos-browser.desktop"
ln -s usr/share/icons/hicolor/512x512/apps/hexos-browser.png "$appdir/hexos-browser.png"
appimage_name="HexOS-Browser-${version}-x86_64.AppImage"
ARCH=x86_64 VERSION="$version" APPIMAGE_EXTRACT_AND_RUN=1 "$tool" \
  --no-appstream --runtime-file "$runtime" --mksquashfs-opt=-processors --mksquashfs-opt=2 \
  "$appdir" "$work/$appimage_name"
"$work/$appimage_name" --appimage-offset

mkdir -p "$output"
install -m 0644 "$work/$deb_name" "$output/$deb_name"
install -m 0755 "$work/$appimage_name" "$output/$appimage_name"
(cd "$output" && sha256sum "$deb_name" "$appimage_name")
