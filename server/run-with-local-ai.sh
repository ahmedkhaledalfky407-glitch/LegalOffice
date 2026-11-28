#!/usr/bin/env bash
# LegalOffice — run the app server with the self-hosted local AI model.
#
# Starts Ollama (if not already running) with the open-source model
# Qwen2.5-7B-Instruct (Q4_K_M), then starts the LegalOffice app server
# in local-AI mode. No external API and no API key are involved.
#
# Requirements: Ollama installed (https://ollama.com/download) — or set
# OLLAMA_BIN to the ollama binary path. The model is downloaded once
# (~4.7 GB) on first run.
set -euo pipefail

OLLAMA_BIN="${OLLAMA_BIN:-ollama}"
OLLAMA_URL="${OLLAMA_URL:-http://127.0.0.1:11434}"
AI_MODEL="${AI_MODEL:-qwen2.5:7b-instruct-q4_K_M}"
cd "$(dirname "$0")/.."

if ! curl -s --max-time 3 "$OLLAMA_URL/api/version" >/dev/null; then
  echo "Starting Ollama…"
  nohup "$OLLAMA_BIN" serve >/tmp/ollama-serve.log 2>&1 &
  for i in $(seq 1 30); do
    curl -s --max-time 2 "$OLLAMA_URL/api/version" >/dev/null && break
    sleep 1
  done
fi

if ! curl -s "$OLLAMA_URL/api/tags" | grep -q 'qwen2.5'; then
  echo "Downloading model $AI_MODEL (one-time, ~4.7 GB)…"
  "$OLLAMA_BIN" pull "$AI_MODEL"
fi

export AI_PROVIDER=local
export OLLAMA_URL AI_MODEL
echo "Starting LegalOffice on http://localhost:${PORT:-8080} (assistant: /assistant)"
exec node server/app-server.mjs
