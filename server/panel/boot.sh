#!/bin/sh
# Entry point of the "mc" pod. Keeps the panel (Node) running; the panel runs Minecraft.
# Minecraft runs detached from the panel, so restarting the panel (deploy) never restarts the game.
set -u
DATA=/data
NODE_VER=v22.12.0
RT="$DATA/runtime/node-$NODE_VER-linux-x64"

fetch() { # url -> stdout
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1"
  elif command -v wget >/dev/null 2>&1; then wget -qO- "$1"
  else echo "[boot] no curl/wget" >&2; return 1; fi
}

if [ ! -x "$RT/bin/node" ]; then
  echo "[boot] installing node $NODE_VER"
  mkdir -p "$DATA/runtime"
  if ! fetch "https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-x64.tar.gz" | tar -xz -C "$DATA/runtime"; then
    echo "[boot] node download failed, retrying in 30s"; sleep 30; exit 1
  fi
fi

child=""
term() {
  echo "[boot] shutting down"
  if [ -n "$child" ]; then kill -TERM "$child" 2>/dev/null; wait "$child"; fi
  exit 0
}
trap term TERM INT

while true; do
  "$RT/bin/node" "$DATA/panel/src/main.js" &
  child=$!
  wait "$child"
  echo "[boot] panel exited with $?, restarting in 3s"
  child=""
  sleep 3
done
