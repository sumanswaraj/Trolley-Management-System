#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p dist/offline
build=$(mktemp -d "$PWD/dist/server.XXXXXXXX")
trap 'rm -rf -- "$build"' EXIT
target="$build/Smart-Trolley-Server"
mkdir -p "$target"/{public,src/{http,services},migrations,docs}
cp server.mjs package{,-lock}.json Dockerfile .dockerignore .gitignore compose{,.production}.yaml deploy.Caddyfile "$target/"
cp .env.production.example "$target/.env.example"
cp docs/PRODUCTION.md "$target/README.md"
cp docs/{API,MONGODB,OPERATIONS,PLANT_POLICY,READER_INTEGRATION}.md "$target/docs/"
cp public/{*.js,index.html,style.css,warehouse.svg} "$target/public/"
for dir in src src/http src/services; do cp "$dir"/*.mjs "$target/$dir/"; done
cp migrations/*.sql "$target/migrations/"
(cd "$build" && zip -Xqr Smart-Trolley-Server.zip Smart-Trolley-Server)
unzip -tq "$build/Smart-Trolley-Server.zip"
mv "$build/Smart-Trolley-Server.zip" dist/offline/
