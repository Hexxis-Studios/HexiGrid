#!/bin/sh
# Ship a compressed empty filesystem. Each VM gets a private writable copy.
set -eu
output=$(realpath -m "$1")
mkdir -p "$(dirname "$output")"
disk=$(mktemp)
archive=$(mktemp "$(dirname "$output")/.hexos-storage.XXXXXXXX")
trap 'rm -f "$disk" "$archive"' EXIT
truncate -s 4G "$disk"
mkfs.ext4 -q -F -m 0 -L writable -E lazy_itable_init=0,lazy_journal_init=0 "$disk"
e2fsck -fn "$disk"
gzip -1 -c "$disk" > "$archive"
chmod 644 "$archive"
mv -f "$archive" "$output"
