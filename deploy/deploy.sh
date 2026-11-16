#!/usr/bin/env bash
# Deploys the current folder to cvgen.ly.my. Run from Git Bash: bash deploy/deploy.sh
# Add --setup the first time, or to prepare a new server.
set -euo pipefail
SERVER=${DEPLOY_SERVER:-ly-server}
cd "$(dirname "$0")/.."
TMPDIR_BAK=$(mktemp)

if [ "${1:-}" = "--setup" ]; then
  ssh "$SERVER" 'bash -s' < <(sed 's/\r$//' deploy/server-setup.sh)
fi

# Every deploy is a new minor version (0.2.0 -> 0.3.0). It's undone if the deploy fails.
cp package.json "$TMPDIR_BAK.package.json"; cp package-lock.json "$TMPDIR_BAK.package-lock.json" 2>/dev/null || true
restore_version() {
  cp "$TMPDIR_BAK.package.json" package.json
  [ -f "$TMPDIR_BAK.package-lock.json" ] && cp "$TMPDIR_BAK.package-lock.json" package-lock.json
  rm -f "$TMPDIR_BAK".package*.json
}
VERSION=$(npm version minor --no-git-tag-version | tr -d 'v\r')
echo "Deploying version $VERSION"

# Secrets and data stay out of the upload: only code goes to the server.
if ! tar czf - --exclude=node_modules --exclude=data --exclude=.env --exclude=notes.txt --exclude=./logo.jpg --exclude=./deploy/cvgen.env --exclude=.git --exclude='*.log' . |
  ssh "$SERVER" 'rm -rf /opt/cvgen/app.new && mkdir -p /opt/cvgen/app.new && tar xzf - -C /opt/cvgen/app.new && sed -i "s/\r$//" /opt/cvgen/app.new/deploy/remote-install.sh && bash /opt/cvgen/app.new/deploy/remote-install.sh'; then
  restore_version
  echo "Deploy failed, so the version stays at the previous number."
  exit 1
fi
rm -f "$TMPDIR_BAK".package*.json
echo "Deployed version $VERSION"
