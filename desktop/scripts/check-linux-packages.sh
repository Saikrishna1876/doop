#!/usr/bin/env bash
# The update feed names each of these files. upload-artifact would succeed
# even if only one of its globs matched. Also check the generated metadata:
# Tauri's automatic GTK dependency is GTK 3 even for a GTK 4 CEF window.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri-chromium"
version=$(jq -r .version tauri.conf.json)
cd target/release/bundle
deb="deb/doop_${version}_amd64.deb"
rpm="rpm/doop-${version}-1.x86_64.rpm"
appimage="appimage/doop_${version}_amd64.AppImage"
for file in "$deb" "$rpm" "$appimage"; do
  test -s "$file" || { echo "Missing Linux package $file" >&2; exit 1; }
done
dpkg-deb --field "$deb" Depends | grep -F 'libgtk-4-1 (>= 4.14)'
rpm -qp --requires "$rpm" | grep -F 'gtk4 >= 4.14'
