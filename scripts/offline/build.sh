#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
out=$root/dist/offline
mkdir -p "$out"
build=$(mktemp -d "$root/dist/build.XXXXXXXX")
trap 'rm -rf -- "$build"' EXIT
mkdir -p "$build/Trolley-Management-Software/public"
cp -r src sample-csv migrations server.mjs package.json package-lock.json scripts/offline/{sample.mjs,offline.mjs,READ-ME.txt,Start-Windows.cmd} "$build/Trolley-Management-Software/"
cp public/*.js public/warehouse.svg public/index.html public/style.css "$build/Trolley-Management-Software/public/"
sed -i 's/$/\r/' "$build/Trolley-Management-Software/Start-Windows.cmd"
cp scripts/offline/preview.mjs "$build/"
cd "$build"
(cd Trolley-Management-Software && npm ci --omit=dev --ignore-scripts --no-fund --no-audit)
node preview.mjs
zip -Xq -9 Trolley-Management-Software-Preview.zip Trolley-Management-Software-Preview.html
unzip -p Trolley-Management-Software-Preview.zip Trolley-Management-Software-Preview.html | cmp - Trolley-Management-Software-Preview.html
zip -qr Trolley-Management-Software-Node24.zip Trolley-Management-Software
cd Trolley-Management-Software
curl -fsSL --retry 2 https://nodejs.org/dist/v24.22.3/win-x64/node.exe -o node.exe
curl -fsSL --retry 2 https://raw.githubusercontent.com/nodejs/node/v24.22.3/LICENSE -o NODE-LICENSE.txt
sha256sum -c <<'HASHES'
86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6  node.exe
5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace  NODE-LICENSE.txt
HASHES
cd ..
zip -qr -3 Trolley-Management-Software-Windows-x64.zip Trolley-Management-Software
unzip -tq Trolley-Management-Software-Windows-x64.zip
unzip -q Trolley-Management-Software-Node24.zip -d verify
node "$root/scripts/offline/check.mjs"
bash "$root/scripts/build-production.sh"
cp "$out/Trolley-Management-Software-Server.zip" .
sha256sum Trolley-Management-Software-*.{html,zip} > SHA256SUMS
cp SHA256SUMS Trolley-Management-Software-*.{html,zip} "$out/"
