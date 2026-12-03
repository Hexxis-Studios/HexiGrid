#!/bin/sh
set -eu
if [ "$(id -u)" -ne 0 ]; then
  printf 'HexOS image assembly needs root inside the Linux build environment. Re-run it in WSL as root.\n' >&2
  exit 1
fi
if ! command -v grep-aptavail >/dev/null 2>&1; then
  printf 'HexOS image assembly needs grep-aptavail from dctrl-tools in the WSL build environment.\n' >&2
  exit 1
fi
source_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
output_dir=${HEXOS_OUTPUT_DIR:-"$source_dir/../../releases/hexos"}
mkdir -p "$output_dir"
output_dir=$(cd "$output_dir" && pwd)
work_dir=$(mktemp -d /var/tmp/hexigrid-hexos.XXXXXXXX)
printf 'HexOS build directory: %s\n' "$work_dir"
cleanup_work() {
  result=$?
  case "$work_dir" in
    /var/tmp/hexigrid-hexos.*)
      if [ "$result" -eq 0 ]; then rm -rf -- "$work_dir"; else printf 'Kept failed HexOS build for diagnosis: %s\n' "$work_dir" >&2; fi
      ;;
    *) printf 'Refusing to clean an unexpected build directory: %s\n' "$work_dir" >&2 ;;
  esac
}
trap cleanup_work EXIT
cp -R "$source_dir/config" "$work_dir/config"
python3 "$source_dir/prepare-shell.py" "$source_dir/design-reference/desktop.html" \
  "$work_dir/config/includes.chroot/opt/hexos/desktop.html"
browser_dir="$work_dir/config/includes.chroot/opt/hexos/browser"
python3 "$source_dir/browser/prepare-browser.py" "$source_dir/browser" "$browser_dir"
sh "$source_dir/browser/stage-runtime.sh" "$browser_dir"
chmod 0755 "$browser_dir/launch"
cd "$work_dir"
lb config --mode ubuntu --distribution noble --architectures amd64 --archive-areas "main universe" --bootstrap-flavour minbase --build-with-chroot false --initramfs casper --memtest none --binary-images iso-hybrid --mirror-bootstrap https://archive.ubuntu.com/ubuntu/ --mirror-chroot https://archive.ubuntu.com/ubuntu/
lb bootstrap
lb chroot
sh "$source_dir/configure-guest.sh" chroot
lb binary_rootfs
sh "$source_dir/package-live.sh" binary/casper/filesystem.squashfs "$output_dir/hexos-amd64.iso"
sh "$source_dir/build-storage.sh" "$output_dir/hexos-storage.raw.gz"
