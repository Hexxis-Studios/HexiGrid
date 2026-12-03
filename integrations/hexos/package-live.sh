#!/bin/sh
# Package an existing Casper filesystem, using the kernel from that same guest.
set -eu
payload=$(realpath "$1")
output=$(realpath -m "$2")
test -s "$payload"
mkdir -p "$(dirname "$output")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/casper" "$stage/isolinux" "$stage/.disk"
kernel=$(unsquashfs -l "$payload" | sed -n 's|^squashfs-root/boot/vmlinuz-||p' | sort -V | tail -1)
test -n "$kernel"
unsquashfs -cat "$payload" "boot/vmlinuz-$kernel" > "$stage/casper/vmlinuz"
unsquashfs -cat "$payload" "boot/initrd.img-$kernel" > "$stage/casper/initrd"
unmkinitramfs "$stage/casper/initrd" "$stage/initramfs"
uuid_file=$(find "$stage/initramfs" -path '*/conf/uuid.conf' -print -quit)
if [ -n "$uuid_file" ]; then
  cp "$uuid_file" "$stage/.disk/casper-uuid"
fi
rm -rf "$stage/initramfs"
cp /usr/lib/ISOLINUX/isolinux.bin /usr/lib/syslinux/modules/bios/ldlinux.c32 "$stage/isolinux/"
printf '%s\n' 'HexOS' > "$stage/.disk/info"
cat > "$stage/isolinux/isolinux.cfg" <<'BOOT'
DEFAULT hexos
PROMPT 0
TIMEOUT 1
LABEL hexos
  KERNEL /casper/vmlinuz
  APPEND initrd=/casper/initrd boot=casper quiet splash noprompt persistent live-media=/dev/sr0 vga=0x318 plymouth.ignore-serial-consoles systemd.show_status=false rd.systemd.show_status=false loglevel=0 logo.nologo vt.global_cursor_default=0
BOOT
(cd "$stage" && md5sum ./casper/vmlinuz ./casper/initrd ./isolinux/ldlinux.c32 ./isolinux/isolinux.cfg ./.disk/info) > "$stage/md5sum.txt"
printf '%s  ./casper/filesystem.squashfs\n' "$(md5sum "$payload" | cut -d' ' -f1)" >> "$stage/md5sum.txt"
tmp=$(mktemp "$(dirname "$output")/.hexos-iso.XXXXXXXX")
trap 'rm -rf "$stage"; rm -f "$tmp"' EXIT
xorriso -as mkisofs -R -J -V HEXOS -b isolinux/isolinux.bin -c isolinux/boot.cat -no-emul-boot -boot-load-size 4 -boot-info-table -o "$tmp" "$stage" -graft-points "casper/filesystem.squashfs=$payload"
xorriso -indev "$tmp" -report_el_torito plain 2>/dev/null | grep -q 'El Torito boot img'
chmod 644 "$tmp"
mv -f "$tmp" "$output"
