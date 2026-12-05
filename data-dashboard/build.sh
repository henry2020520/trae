#!/bin/sh
set -eu

mkdir -p dist/public
cp server.js package.json dist/
cp index.html dist/public/
rm -rf dist/public/assets
cp -R assets dist/public/assets
cp run.sh dist/run.sh
chmod 755 dist/run.sh
