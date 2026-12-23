# The suite as CI runs it: Linux, two CPUs, a headless Chromium. Built and run
# by scripts/test-linux.sh, for a browser test that fails on CI and passes on
# a Mac. tests/linux.Dockerfile.dockerignore includes a local add-on when present.
# Builders without Dockerfile-specific ignore support use the standalone context.
# the Node CI and production run (.node-version), on the Debian of the production image
FROM node:26.15.1-trixie

# Chrome for Testing has no Linux arm64 build, so an Apple Silicon Mac gets
# Debian's Chromium here; an x64 host gets the Chrome CI pins (.chrome-version).
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation unzip ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# the Bun packageManager pins, from its own image
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx

WORKDIR /work
# Chrome comes before the dependencies, so a bun.lock change does not download
# it again. It is the archive CI's `browsers install` fetches, unpacked the same
# way. A failed install must fail the build: an empty path would let the tests
# fall back to Debian's Chromium and pass for a browser CI does not run.
COPY .chrome-version ./
RUN set -e; \
    if [ "$(dpkg --print-architecture)" = amd64 ]; then \
      curl -fsSL -o /tmp/chrome.zip \
        "https://storage.googleapis.com/chrome-for-testing-public/$(cat .chrome-version)/linux64/chrome-linux64.zip"; \
      unzip -q /tmp/chrome.zip -d /opt/chrome; \
      rm /tmp/chrome.zip; \
      echo /opt/chrome/chrome-linux64/chrome > /opt/chrome-path; \
    else echo /usr/bin/chromium > /opt/chrome-path; fi; \
    "$(cat /opt/chrome-path)" --version
COPY package.json bun.lock ./
# Bun's download cache outlives the layer, so a bun.lock change fetches only
# the packages it changed
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
COPY . .
RUN bun scripts/register-addons.mjs

# root in a container has no user namespaces for Chromium's sandbox
ENV CI=true CHROME_NO_SANDBOX=1
# TEST_SCRIPT names the package script to run (scripts/test-linux.sh passes it)
ENTRYPOINT ["sh", "-c", "CHROME_PATH=$(cat /opt/chrome-path) exec bun run \"${TEST_SCRIPT:-test}\" -- \"$@\"", "test"]
