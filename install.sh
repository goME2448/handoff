#!/bin/bash
# Installs Handoff. Re-run after any edit, then press reload on the extension at
# chrome://extensions on both machines.
#
# Mac: copies the extension, the native host (Mac -> PC) and the receiver
# (PC -> Mac) out of the repo into Application Support (Chrome and launchd would
# need a Documents permission to read them from ~/Documents), registers the host
# with Chrome and (re)starts the receiver.
# PC: copies the extension, shared token included, to the folder named in the config.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cfg="$here/handoff.config.json"
[ -f "$cfg" ] || { echo "copy handoff.config.example.json to handoff.config.json and fill it in" >&2; exit 1; }
get() { node -p "const c = require(process.argv[1]); $1" "$cfg"; }

node_bin="$(get c.node)"
mac_ip="$(get c.mac.tailnetIp)"
port="$(get c.mac.port)"
pc="$(get c.pc.ssh)"
pc_ext="$(get c.pc.extensionDir)"
dest="$HOME/Library/Application Support/Handoff"
hosts="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
agent="$HOME/Library/LaunchAgents/io.thornlabs.handoff.plist"
# Chrome derives an unpacked extension's ID from the "key" in its manifest.
ext_id="$(node -p "require('crypto').createHash('sha256').update(Buffer.from(require(process.argv[1]).key, 'base64')).digest('hex').slice(0, 32).replace(/./g, (h) => 'abcdefghijklmnop'[parseInt(h, 16)])" "$here/extension/manifest.json")"

mkdir -p "$dest/extension" "$hosts"
cp -R "$here/extension/manifest.json" "$here/extension/background.js" "$here/extension/restore.js" "$here/extension/icons" "$dest/extension/"
for f in send-to-pc.mjs receive.mjs; do
  { echo "#!$node_bin"; tail -n +2 "$here/mac/$f"; } > "$dest/$f"
  chmod 755 "$dest/$f"
done
node -e '
  const c = require(process.argv[1]);
  require("fs").writeFileSync(process.argv[2], JSON.stringify({
    bind: c.mac.tailnetIp, port: c.mac.port, pcSsh: c.pc.ssh, pcChrome: c.pc.chrome,
    chrome: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  }, null, 2) + "\n");' "$cfg" "$dest/config.json"

# The token is made once and kept, so re-installing never strands the PC's copy.
[ -s "$dest/token" ] || (umask 077 && openssl rand -hex 32 > "$dest/token")
cat > "$dest/extension/config.js" <<EOF
// Written by install.sh. Holds the shared token, so it never enters git.
export const RECEIVER = 'http://$mac_ip:$port/open';
export const TOKEN = '$(cat "$dest/token")';
EOF

cat > "$hosts/io.thornlabs.handoff.json" <<EOF
{
  "name": "io.thornlabs.handoff",
  "description": "Opens tabs in the PC's Chrome",
  "path": "$dest/send-to-pc.mjs",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$ext_id/"]
}
EOF

sed -e "s#__NODE__#$node_bin#" -e "s#__DEST__#$dest#" -e "s#__HOME__#$HOME#g" "$here/mac/io.thornlabs.handoff.plist" > "$agent"
launchctl bootout "gui/$(id -u)/io.thornlabs.handoff" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$agent"
echo "mac: installed to $dest, receiver (re)started"

if ssh -o BatchMode=yes -o ConnectTimeout=5 "$pc" "mkdir -p '$pc_ext'" < /dev/null; then
  scp -q -r "$dest/extension/"* "$pc:$pc_ext/"
  echo "pc: extension copied to $pc_ext"
else
  echo "pc: unreachable, extension not copied (re-run when it is up)" >&2
fi
