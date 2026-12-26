#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
out=$root/dist/offline
mkdir -p "$out"
build=$(mktemp -d "$root/dist/build.XXXXXXXX")
trap 'rm -rf -- "$build"' EXIT
mkdir -p "$build/Trolley-Management-System/public"
cp -r src sample-csv migrations server.mjs package.json package-lock.json scripts/offline/{sample.mjs,offline.mjs,READ-ME.txt,Start-Windows.cmd} "$build/Trolley-Management-System/"
cp public/*.js public/warehouse.svg public/index.html public/style.css "$build/Trolley-Management-System/public/"
sed -i 's/$/\r/' "$build/Trolley-Management-System/Start-Windows.cmd"
cp scripts/offline/preview.mjs "$build/"
cd "$build"
(cd Trolley-Management-System && npm ci --omit=dev --ignore-scripts --no-fund --no-audit)
node preview.mjs
zip -Xq -9 Trolley-Management-System-Preview.zip Trolley-Management-System-Preview.html
unzip -p Trolley-Management-System-Preview.zip Trolley-Management-System-Preview.html | cmp - Trolley-Management-System-Preview.html
zip -qr Trolley-Management-System-Node24.zip Trolley-Management-System
cd Trolley-Management-System
curl -fsSL --retry 2 https://nodejs.org/dist/v24.22.3/win-x64/node.exe -o node.exe
curl -fsSL --retry 2 https://raw.githubusercontent.com/nodejs/node/v24.22.3/LICENSE -o NODE-LICENSE.txt
sha256sum -c <<'HASHES'
86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6  node.exe
5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace  NODE-LICENSE.txt
HASHES
cd ..
zip -qr -3 Trolley-Management-System-Windows-x64.zip Trolley-Management-System
unzip -tq Trolley-Management-System-Windows-x64.zip
unzip -q Trolley-Management-System-Node24.zip -d verify
node "$root/scripts/offline/check.mjs"
bash "$root/scripts/build-production.sh"
cp "$out/Trolley-Management-System-Server.zip" .
sha256sum Trolley-Management-System-*.{html,zip} > SHA256SUMS
cp SHA256SUMS Trolley-Management-System-*.{html,zip} "$out/"
