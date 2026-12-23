#!/bin/bash
set -euo pipefail

# iPhone Duo chooses its window size from the SDK linked into the executable.
# https://developer.apple.com/iphone-duo/prepare/
sdk=$(xcrun vtool -show-build "$1" | awk '$1 == "sdk" { print $2 }')
echo "Linked iOS SDK: $sdk"
if [[ ! $sdk =~ ^([0-9]+)\.([0-9]+)(\.[0-9]+)?$ ]] ||
   (( BASH_REMATCH[1] < 27 || (BASH_REMATCH[1] == 27 && BASH_REMATCH[2] < 1) )); then
  echo "::error::Build with iOS SDK 27.1 or newer for edge-to-edge iPhone Duo support."
  exit 1
fi
