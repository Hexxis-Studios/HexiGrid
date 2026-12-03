#!/bin/sh
# Bundle the already built browser with the Flathub Electron BaseApp's zypak.
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$source_dir/../../.." && pwd)
version=${1:-0.1.0}
output=${2:-"$repo_root/releases/hexos-browser"}
id=com.hexxisstudios.HexOSBrowser
platform=org.freedesktop.Platform
base_app=org.electronjs.Electron2.BaseApp
branch=25.08
runtime_repo='https://flathub.org/repo/flathub.flatpakrepo'
dpkg --validate-version "$version"
case "$version" in
  *[!A-Za-z0-9.+~-]*) printf '%s\n' 'Use a package version without an epoch.' >&2; exit 1 ;;
esac

work=$(mktemp -d "${TMPDIR:-/tmp}/hexos-browser-flatpak-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
build="$work/build"
flatpak build-init --arch=x86_64 --base="$base_app" --base-version="$branch" \
  "$build" "$id" "$platform" "$platform" "$branch"
browser="$build/files/lib/hexos-browser"
launcher="$build/files/bin/hexos-browser"
desktop="$build/files/share/applications/$id.desktop"
icon="$build/files/share/icons/hicolor/512x512/apps/$id.png"
licenses="$build/files/share/doc/hexos-browser"
mkdir -p "$(dirname "$desktop")" "$(dirname "$icon")" "$(dirname "$launcher")" "$licenses"
python3 "$source_dir/prepare-browser.py" "$source_dir" "$browser"
sh "$source_dir/stage-runtime.sh" "$browser"
chmod 0755 "$browser/launch"
ln -s ../lib/hexos-browser/launch "$launcher"
cp "$repo_root/public/icon-512.png" "$icon"
cp "$repo_root/LICENSE.md" "$licenses/copyright"
cp "$source_dir/UPSTREAM.md" "$licenses/upstream.md"
cat > "$desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=HexOS Browser
Comment=Browse the web with separate local profiles
Exec=hexos-browser
Icon=$id
Terminal=false
Categories=Network;WebBrowser;
DESKTOP
desktop-file-validate "$desktop"
flatpak build-finish --command=hexos-browser --share=network --share=ipc \
  --socket=wayland --socket=fallback-x11 --socket=pulseaudio --device=dri \
  --persist=.config/hexos-browser "$build"
flatpak build-export --arch=x86_64 "$work/repo" "$build" stable
artifact="HexOS-Browser-${version}-x86_64.flatpak"
flatpak build-bundle --arch=x86_64 --runtime-repo="$runtime_repo" \
  "$work/repo" "$work/$artifact" "$id" stable
mkdir -p "$output"
install -m 0644 "$work/$artifact" "$output/$artifact"
(cd "$output" && sha256sum "$artifact")
