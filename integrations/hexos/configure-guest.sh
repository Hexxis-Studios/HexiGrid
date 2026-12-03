#!/bin/sh
# Run against a staged Ubuntu filesystem, before creating its squashfs.
set -eu
guest=$(realpath "$1")
test "$guest" != / && test -f "$guest/usr/share/initramfs-tools/scripts/casper-bottom/25adduser" || {
  test "$guest" != / && test -f "$guest/usr/share/hexos/casper/25adduser"
}
source_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
cd "$source_dir/config/includes.chroot"
# Windows checkouts may expose every source entry as writable or executable.
find . -type d -exec install -d -o root -g root -m 0755 "$guest/{}" \;
find . -type f -exec install -o root -g root -m 0644 '{}' "$guest/{}" \;
# Normalize the authored overlay without rewriting the bundled Chromium runtime.
find . -path './opt/hexos/browser' -prune -o -type f \( \
  -name '*.conf' -o -name '*.css' -o -name '*.desktop' -o -name '*.js' -o \
  -name '*.plymouth' -o -name '*.py' -o -name '*.script' -o -name '*.svg' -o \
  -name '49hexos-session-defaults' -o -name 'gtkrc' -o -name 'panel' -o -name 'themerc' \
  \) -exec sed -i 's/\r$//' "$guest/{}" \;
sed -i 's/\r$//' "$guest/opt/hexos/browser/launch"
chmod 0755 "$guest/opt/hexos/first-login.py" "$guest/opt/hexos/hexos-shell.py" "$guest/opt/hexos/hexos-greeter.py"
chmod 0755 "$guest/opt/hexos/hexos-agent.py"
install -m 0644 "$source_dir/../hexigrid-link/references/hexos.md" "$guest/opt/hexos/AGENT-SKILL.md"
chmod 0755 "$guest/opt/hexos/browser/launch" "$guest/opt/hexos/browser/electron"
if [ -f "$guest/opt/hexos/browser/chrome-sandbox" ]; then chown root:root "$guest/opt/hexos/browser/chrome-sandbox"; chmod 4755 "$guest/opt/hexos/browser/chrome-sandbox"; fi
ob_defaults="$guest/etc/xdg/openbox/LXDE/rc.xml"
if ! grep -q 'class="Pcmanfm"' "$ob_defaults"; then
  install -d "$guest/usr/share/hexos"
  cp "$ob_defaults" "$guest/usr/share/hexos/lxde-stock-rc.xml"
  sed -i '/<theme>/,/<\/theme>/s/<name>Onyx<\/name>/<name>HexOS<\/name>/; /<applications>/a\  <application class="Pcmanfm" type="normal"><position force="yes"><x>center</x><y>center</y></position></application>' "$ob_defaults"
fi
# The custom shell owns the wallpaper and panel. PCManFM still opens files.
sed -i '/^@lxpanel --profile LXDE$/d; /^@pcmanfm --desktop --profile LXDE$/d' "$guest/etc/xdg/lxsession/LXDE/autostart"
sed -i 's|^sNet/ThemeName=.*|sNet/ThemeName=HexOS|; s|^sNet/IconThemeName=.*|sNet/IconThemeName=Adwaita|' "$guest/etc/xdg/lxsession/LXDE/desktop.conf"
python3 "$source_dir/prepare-shell.py" "$source_dir/design-reference/desktop.html" "$guest/opt/hexos/desktop.html"
install -d "$guest/usr/share/hexos/casper"
for script in 15autologin 25adduser; do
  chroot "$guest" dpkg-divert --quiet --local --add --rename --divert "/usr/share/hexos/casper/$script" "/usr/share/initramfs-tools/scripts/casper-bottom/$script"
done
# Keep the virtual CD mounted until poweroff. Casper ejects it even with noprompt.
systemctl --root="$guest" mask casper.service
chroot "$guest" update-alternatives --install /usr/share/backgrounds/default desktop-background /usr/share/backgrounds/hexos.svg 100
chroot "$guest" update-alternatives --install /usr/share/plymouth/themes/default.plymouth default.plymouth /usr/share/plymouth/themes/hexos/hexos.plymouth 200
chroot "$guest" update-alternatives --set default.plymouth /usr/share/plymouth/themes/hexos/hexos.plymouth
systemctl --root="$guest" enable hexos-grow-writable.service
# QEMU standard VGA uses the Bochs DRM driver for the early framebuffer.
grep -qx bochs "$guest/etc/initramfs-tools/modules" || echo bochs >> "$guest/etc/initramfs-tools/modules"
chroot "$guest" update-initramfs -u -k all
