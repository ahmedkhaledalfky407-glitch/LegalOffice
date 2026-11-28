#!/usr/bin/env bash
# LegalOffice — run the app server with self-hosted local AI models.
#
# Starts Ollama (if not already running), makes sure the selectable local
# models are downloaded, then starts the LegalOffice app server in
# local-AI mode. Inference is 100% on this machine: no external API is
# called and no API key is involved.
#
# Models (all stay installed side by side; the chat request may pick one
# via {"model": "..."}, default is the first):
#   qwen2.5:7b-instruct-q4_K_M     — DEFAULT: strongest model verified to
#                                    load and answer reliably on a ~6 GB
#                                    RAM host (see AI_TEST_RESULTS.md)
#   qwen3.5:9b                     — stronger on paper; needs an 8 GB+ host
#                                    (its ~5.4 GB model buffer does not fit
#                                    a ~6 GB host) — set AI_MODEL=qwen3.5:9b
#                                    there to make it the default
#   iKhalid/ALLaM:7b-q4_K_M        — Arabic-native (SDAIA ALLaM-7B-Instruct)
#
# Optional protection (see DEPLOY.md): set AI_API_TOKEN to require an
# access token on /api/ai/*, e.g.  AI_API_TOKEN='...' bash server/run-with-local-ai.sh
#
# Requirements: Ollama installed (https://ollama.com/download) — or set
# OLLAMA_BIN to the ollama binary path. Models download once (~14 GB total).
set -euo pipefail

OLLAMA_BIN="${OLLAMA_BIN:-ollama}"
OLLAMA_URL="${OLLAMA_URL:-http://127.0.0.1:11434}"
AI_MODEL="${AI_MODEL:-qwen2.5:7b-instruct-q4_K_M}"
AI_MODELS="${AI_MODELS:-qwen2.5:7b-instruct-q4_K_M,qwen3.5:9b,iKhalid/ALLaM:7b-q4_K_M}"
cd "$(dirname "$0")/.."

if ! curl -s --max-time 3 "$OLLAMA_URL/api/version" >/dev/null; then
  echo "Starting Ollama…"
  # One loaded model at a time and no parallel requests: this host is
  # CPU-only with limited RAM, and these settings protect both.
  OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1 \
    nohup "$OLLAMA_BIN" serve >/tmp/ollama-serve.log 2>&1 &
  for i in $(seq 1 30); do
    curl -s --max-time 2 "$OLLAMA_URL/api/version" >/dev/null && break
    sleep 1
  done
fi

IFS=',' read -ra MODEL_LIST <<< "$AI_MODELS"
for m in "${MODEL_LIST[@]}"; do
  if ! curl -s "$OLLAMA_URL/api/tags" | grep -q "\"name\":\"$m\""; then
    echo "Downloading model $m (one-time)…"
    "$OLLAMA_BIN" pull "$m"
  fi
done

export AI_PROVIDER=local
export OLLAMA_URL AI_MODEL AI_MODELS
echo "Starting LegalOffice on http://localhost:${PORT:-8080} (assistant: /assistant)"
echo "AI models: $AI_MODELS (default: $AI_MODEL)"
exec node server/app-server.mjs
