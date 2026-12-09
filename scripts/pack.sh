#!/bin/sh
# pack.sh <dir> <name> [part size]
# Packs the contents of <dir> as prebuilt/<name>.tar.zst, cut into parts (<name>.tar.zst.00, .01, ...),
# and records the SHA-256 of the whole archive in prebuilt/SHA256SUMS. scripts/unpack.ts is its reverse.
set -eu
HERE=$(cd "$(dirname "$0")/.." && pwd)
DIR=$1
NAME=$2
PART=${3:-45M}
OUT="$HERE/prebuilt"
mkdir -p "$OUT"
rm -f "$OUT/$NAME.tar.zst."*
TMP=$(mktemp "$OUT/.pack.XXXXXX")
# sorted names and fixed owners and times: the same input gives the same archive
tar -C "$DIR" --sort=name --owner=0 --group=0 --numeric-owner --mtime='2026-01-01 00:00:00' -cf - . | zstd -19 -T0 -q -c > "$TMP"
SUM=$(sha256sum "$TMP" | cut -d' ' -f1)
split -b "$PART" -d -a 2 "$TMP" "$OUT/$NAME.tar.zst."
rm -f "$TMP"
touch "$OUT/SHA256SUMS"
grep -v "  $NAME.tar.zst\$" "$OUT/SHA256SUMS" > "$OUT/SHA256SUMS.new" || true
echo "$SUM  $NAME.tar.zst" >> "$OUT/SHA256SUMS.new"
sort -k2 "$OUT/SHA256SUMS.new" > "$OUT/SHA256SUMS"
rm -f "$OUT/SHA256SUMS.new"
ls -la "$OUT" | grep "$NAME" | awk '{print $5, $9}'
