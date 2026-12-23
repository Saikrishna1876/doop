#!/bin/sh
# Run the test suite the way CI does: in a Linux container on two CPUs.
#
#   bun run test:linux                              the whole suite
#   bun run test:linux tests/rulers.browser.test.ts  one file
#   bun run test:linux --shard=3/4                  one CI shard
#
# Browser tests that pass on a Mac and fail on CI usually fail here too, and
# the clipboard tests, which a Mac skips, run. Needs Docker.
#
# TEST_SCRIPT picks another package script to run in the container instead of
# `test`, for a script that needs Linux: TEST_SCRIPT=<script> sh scripts/test-linux.sh
#
# The container runs the image this build printed, by its id, not the
# doop-test-linux tag: a run from another checkout at the same time rebuilds
# the tag between this build and this run, and would test that checkout.
set -eu
cd "$(dirname "$0")/.."
image=$(docker build --quiet --file tests/linux.Dockerfile --tag doop-test-linux .)
exec docker run --rm --cpus 2 --memory 7g --shm-size 1g --env TEST_SCRIPT="${TEST_SCRIPT:-test}" "$image" "$@"
