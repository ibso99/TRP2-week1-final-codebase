#!/usr/bin/env bash
set -eu
project="$(cd "$(dirname "$0")/.." && pwd)"
node_bin="$(readlink -f "$(command -v node)")"
unshare --user --map-root-user --net -- \
  bwrap --unshare-pid --unshare-ipc --unshare-uts --clearenv \
    --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --proc /proc --dev /dev --tmpfs /tmp \
    --ro-bind "$node_bin" /runtime/node --ro-bind "$project" /app \
    --setenv PATH /runtime:/usr/bin --setenv HOME /tmp --chdir /app \
    /runtime/node tests/pi-smoke.mjs "$@"
