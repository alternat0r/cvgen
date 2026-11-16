#!/usr/bin/env bash
# Installs the release in /opt/cvgen/app.new. Started by deploy.sh; runs as root on the server.
# If the new version doesn't come up, the previous one is put back.
set -euo pipefail

NEW=/opt/cvgen/app.new
APP=/opt/cvgen/app
OLD=/opt/cvgen/app.old
VHOST=/etc/apache2/sites-available/cvgen.ly.my.conf
ENV_FILE=/etc/cvgen/cvgen.env

find "$NEW/deploy" -type f -exec sed -i 's/\r$//' {} +

if [ ! -f "$ENV_FILE" ]; then
  install -m 640 -g cvgen "$NEW/deploy/cvgen.env.example" "$ENV_FILE"
fi

# Third-party install scripts run as the unprivileged user.
chown -R cvgen:cvgen "$NEW"
runuser -u cvgen -- env HOME=/var/lib/cvgen PUPPETEER_CACHE_DIR=/opt/cvgen/puppeteer \
  PATH="/opt/cvgen/node/bin:$PATH" npm_config_cache=/tmp/cvgen-npm \
  bash -c "cd '$NEW' && npm ci --omit=dev --no-audit --no-fund --loglevel=error"
rm -rf /tmp/cvgen-npm
# The running app can read its code, but not change it.
chown -R root:cvgen "$NEW"
chmod -R go-w,g+rX,o-rwx "$NEW"
chmod 755 "$NEW"

install -m 644 "$NEW/deploy/cvgen.service" /etc/systemd/system/cvgen.service
systemctl daemon-reload

is_up() {
  for _ in $(seq 1 40); do
    curl -fsS --max-time 2 http://127.0.0.1:3100/api/me >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  return 1
}

rm -rf "$OLD"
[ -d "$APP" ] && mv "$APP" "$OLD"
mv "$NEW" "$APP"
systemctl enable --quiet cvgen
systemctl restart cvgen

if ! is_up; then
  echo "The new version didn't start. Recent logs:" >&2
  journalctl -u cvgen -n 25 --no-pager >&2 || true
  if [ -d "$OLD" ]; then
    rm -rf "$APP"
    mv "$OLD" "$APP"
    systemctl restart cvgen
    echo "Put the previous version back." >&2
  else
    systemctl stop cvgen
    systemctl disable --quiet cvgen
  fi
  exit 1
fi

# Apache is only touched once the app works, and only reloaded if the config is valid.
if ! cmp -s "$APP/deploy/cvgen.ly.my.conf" "$VHOST" || [ ! -e /etc/apache2/sites-enabled/cvgen.ly.my.conf ]; then
  had_vhost=no
  [ -f "$VHOST" ] && cp -a "$VHOST" "$VHOST.bak" && had_vhost=yes
  install -m 644 "$APP/deploy/cvgen.ly.my.conf" "$VHOST"
  a2ensite -q cvgen.ly.my
  if ! apache2ctl configtest; then
    echo "Apache rejected the config, so it was not reloaded." >&2
    if [ "$had_vhost" = yes ]; then
      mv "$VHOST.bak" "$VHOST"
    else
      a2dissite -q cvgen.ly.my
      rm -f "$VHOST"
    fi
    exit 1
  fi
  rm -f "$VHOST.bak"
  systemctl reload apache2
fi

rm -rf "$OLD"
echo "Deployed. Service: $(systemctl is-active cvgen)"
