#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
out=$root/dist/offline
mkdir -p "$out"
build=$(mktemp -d "$root/dist/build.XXXXXXXX")
trap 'rm -rf -- "$build"' EXIT
mkdir -p "$build/Smart-Trolley/public"
cp -r src sample-csv migrations server.mjs package.json package-lock.json scripts/offline/{sample.mjs,offline.mjs,READ-ME.txt,Start-Windows.cmd} "$build/Smart-Trolley/"
cp public/*.js public/warehouse.svg public/index.html public/style.css "$build/Smart-Trolley/public/"
sed -i 's/$/\r/' "$build/Smart-Trolley/Start-Windows.cmd"
cp scripts/offline/preview.mjs "$build/"
cd "$build"
(cd Smart-Trolley && npm ci --omit=dev --ignore-scripts --no-fund --no-audit)
node preview.mjs
zip -Xq -9 Smart-Trolley-Preview.zip Smart-Trolley-Preview.html
unzip -p Smart-Trolley-Preview.zip Smart-Trolley-Preview.html | cmp - Smart-Trolley-Preview.html
zip -qr Smart-Trolley-Node24.zip Smart-Trolley
cd Smart-Trolley
curl -fsSL --retry 2 https://nodejs.org/dist/v24.22.3/win-x64/node.exe -o node.exe
curl -fsSL --retry 2 https://raw.githubusercontent.com/nodejs/node/v24.22.3/LICENSE -o NODE-LICENSE.txt
sha256sum -c <<'HASHES'
86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6  node.exe
5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace  NODE-LICENSE.txt
HASHES
cd ..
zip -qr -3 Smart-Trolley-Windows-x64.zip Smart-Trolley
unzip -tq Smart-Trolley-Windows-x64.zip
unzip -q Smart-Trolley-Node24.zip -d verify
node "$root/scripts/offline/check.mjs"
bash "$root/scripts/build-production.sh"
cp "$out/Smart-Trolley-Server.zip" .
sha256sum Smart-Trolley-*.{html,zip} > SHA256SUMS
cp SHA256SUMS Smart-Trolley-*.{html,zip} "$out/"
