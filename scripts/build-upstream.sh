#!/bin/sh
# build-upstream.sh [work dir]
#
# Rebuilds the archives in prebuilt/ from source. Not part of installing the app (the archives are in the
# repository); this is how they were made, for whoever changes a patch or moves to a newer LibreChat.
#
#   1. upstream/ (the git submodule, LibreChat at the pinned tag) is exported into the work directory
#   2. patches/*.patch are applied
#   3. `npm ci` and `npm run frontend` build the workspace packages and the web client, as upstream's
#      Dockerfile does (Node.js of upstream's .nvmrc)
#   4. the same patched tree is installed again with production dependencies only, for the workspaces the
#      server uses, and the built folders are copied in
#   5. scripts/assemble.sh keeps what runs; the result is packed as prebuilt/librechat.tar.zst.NN
#   6. Meilisearch's release binary is downloaded, checked and packed as prebuilt/meilisearch.tar.zst.NN
#
# Needs: git, node and npm (the version in upstream/.nvmrc), tar, zstd, curl, sha256sum, patch. About 4 GB of disk.
set -eu
HERE=$(cd "$(dirname "$0")/.." && pwd)
WORK=${1:-$HERE/.cache/build}
MEILI_VERSION=v1.35.1
MEILI_SHA256=fe20439ecfec1eb380f069dda0d9a2c2a595b35b915f416deb89214aab98d98e
PART=45M

rm -rf "$WORK/full" "$WORK/prod" "$WORK/out"
mkdir -p "$WORK/out"
for t in full prod; do
  git -C "$HERE/upstream" archive --prefix="$t/" HEAD | tar -x -C "$WORK"
  for p in "$HERE"/patches/*.patch; do patch -d "$WORK/$t" -p1 -s < "$p"; done
done

(cd "$WORK/full" && npm ci --no-audit --no-fund && NODE_OPTIONS=--max-old-space-size=8192 npm run frontend)
(cd "$WORK/prod" && npm ci --omit=dev --no-audit --no-fund --include-workspace-root \
  --workspace api --workspace packages/api --workspace packages/data-schemas --workspace packages/data-provider)
for p in api data-schemas data-provider; do cp -r "$WORK/full/packages/$p/dist" "$WORK/prod/packages/$p/"; done
cp -r "$WORK/full/client/dist" "$WORK/prod/client/"

"$HERE/scripts/assemble.sh" "$WORK/prod" "$WORK/out/librechat"

mkdir -p "$WORK/out/meilisearch"
curl -fL --retry 3 -o "$WORK/out/meilisearch/meilisearch" \
  "https://github.com/meilisearch/meilisearch/releases/download/$MEILI_VERSION/meilisearch-linux-amd64"
echo "$MEILI_SHA256  $WORK/out/meilisearch/meilisearch" | sha256sum -c -
chmod 755 "$WORK/out/meilisearch/meilisearch"
curl -fL --retry 3 -o "$WORK/out/meilisearch/LICENSE" "https://raw.githubusercontent.com/meilisearch/meilisearch/$MEILI_VERSION/LICENSE"

"$HERE/scripts/pack.sh" "$WORK/out/librechat" librechat "$PART"
"$HERE/scripts/pack.sh" "$WORK/out/meilisearch" meilisearch "$PART"
