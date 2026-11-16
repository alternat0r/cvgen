#!/usr/bin/env bash
# One-time server preparation. Runs as root on the server; safe to run again.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l

# Chrome's shared libraries, and fonts matching the ones templates ask for.
apt-get install -y -qq --no-install-recommends --no-upgrade \
  libatk-bridge2.0-0t64 libatk1.0-0t64 libcups2t64 libgbm1 libasound2t64 libxdamage1 \
  libxcomposite1 libxfixes3 libxrandr2 libpango-1.0-0 libcairo2 \
  fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea >/dev/null

id cvgen >/dev/null 2>&1 || useradd --system --home-dir /var/lib/cvgen --shell /usr/sbin/nologin cvgen
install -d -m 755 /opt/cvgen
install -d -o cvgen -g cvgen -m 700 /var/lib/cvgen
install -d -o cvgen -g cvgen -m 755 /opt/cvgen/puppeteer
install -d -m 750 -g cvgen /etc/cvgen

# The app's own Node and npm. Other apps on this server keep theirs.
NODE_VERSION=v22.23.2
if [ ! -x /opt/cvgen/node/bin/npm ]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  file="node-$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSL --max-time 300 -o "$work/$file" "https://nodejs.org/dist/$NODE_VERSION/$file"
  curl -fsSL --max-time 30 -o "$work/SHASUMS256.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  (cd "$work" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -)
  rm -rf /opt/cvgen/node
  mkdir /opt/cvgen/node
  tar xJf "$work/$file" -C /opt/cvgen/node --strip-components=1 --no-same-owner
fi
echo "node for cvgen: $(/opt/cvgen/node/bin/node -v), npm $(PATH="/opt/cvgen/node/bin:$PATH" npm -v)"
