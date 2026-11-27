#!/usr/bin/env bash
set -eu
umask 077
ulimit -c 0
export XDG_CONFIG_HOME=/data/.config XDG_DATA_HOME=/data/.local/share XDG_CACHE_HOME=/data/.cache
export XDG_RUNTIME_DIR=/data/.run
mkdir -p "$XDG_RUNTIME_DIR"
exec env ELECTRON_RUN_AS_NODE=1 /opt/cherry-studio/CherryStudio /opt/bridge/gateway.cjs
