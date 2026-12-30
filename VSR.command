#!/bin/zsh
# Finder entry point. Keep the caller's directory for relative audio paths.
set -eu
root=${0:A:h}
(
  cd "$root"
  if [[ ${1:-} == console ]]; then
    uv sync --frozen --inexact --extra console
  elif [[ ! -x .venv/bin/vsr ]]; then
    uv sync --frozen
  fi
  if [[ ! -f src/vsr/web/index.html ]] || [[ -n "$(find frontend/src frontend/index.html frontend/package-lock.json frontend/vite.config.ts -newer src/vsr/web/index.html -print -quit)" ]]; then
    cd frontend
    if [[ ! -x node_modules/.bin/vite ]]; then
      npm ci
    fi
    npm run build
  fi
)
exec "$root/.venv/bin/vsr" "$@"
