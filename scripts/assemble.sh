#!/bin/sh
# assemble.sh <built upstream tree> <out dir>
#
# Copies, from a LibreChat tree that has been patched, installed and built (see build-upstream.sh), the
# files its server needs at run time: the server's source, the three built workspace packages, the built
# web client and the production node_modules. Leaves out what never runs: tests, source maps, type
# declarations.
set -eu
SRC=$(cd "$1" && pwd)
OUT=$2
rm -rf "$OUT"
mkdir -p "$OUT/packages" "$OUT/client/public" "$OUT/vendor"
cp "$SRC/package.json" "$SRC/LICENSE" "$OUT/"
# the server itself
tar -C "$SRC" -cf - --exclude='*.spec.js' --exclude='*.test.js' --exclude='__mocks__' --exclude='__tests__' \
  --exclude='api/test' --exclude='api/logs' --exclude='api/data' --exclude='api/node_modules/.cache' --exclude='jest.config.js' api | tar -C "$OUT" -xf -
# workspace packages the server imports (node_modules/@librechat/* and librechat-data-provider link here)
for p in api data-schemas data-provider; do
  mkdir -p "$OUT/packages/$p"
  cp "$SRC/packages/$p/package.json" "$OUT/packages/$p/"
  tar -C "$SRC/packages/$p" -cf - --exclude='*.map' --exclude='*.d.ts' --exclude='*.d.cts' --exclude='*.d.mts' dist | tar -C "$OUT/packages/$p" -xf -
  # dependencies npm installed inside the package instead of at the top
  [ -d "$SRC/packages/$p/node_modules" ] && cp -r "$SRC/packages/$p/node_modules" "$OUT/packages/$p/"
done
cp -r "$SRC/vendor/code" "$OUT/vendor/code"
# the web client
cp -r "$SRC/client/dist" "$OUT/client/dist"
[ -f "$SRC/client/public/mcp-sandbox.html" ] && cp "$SRC/client/public/mcp-sandbox.html" "$OUT/client/public/"
# production dependencies
tar -C "$SRC" -cf - --exclude='*.map' --exclude='*.d.ts' --exclude='*.d.cts' --exclude='*.d.mts' --exclude='*.tsbuildinfo' \
  --exclude='node_modules/.cache' --exclude='node_modules/.package-lock.json' node_modules | tar -C "$OUT" -xf -
# links of workspaces that are not shipped
for l in "$OUT"/node_modules/@librechat/* "$OUT"/node_modules/*; do
  [ -L "$l" ] && [ ! -e "$l" ] && rm "$l"
done
du -sh "$OUT" | sed 's/^/assembled: /'
