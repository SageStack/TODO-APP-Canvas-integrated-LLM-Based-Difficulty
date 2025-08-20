#!/usr/bin/env bash
set -e
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
echo "==> Installing canvas-sync deps"
cd "$ROOT_DIR/canvas-sync"
if command -v pnpm >/dev/null 2>&1; then
  pnpm i
  pnpm exec playwright install
  echo "==> Launching one-time login (headed)"
  pnpm run login
else
  npm i
  npx playwright install
  echo "==> Launching one-time login (headed)"
  npm run login
fi

echo "==> Installing todo-webapp deps"
cd "$ROOT_DIR/todo-webapp"
if [ ! -f ".env" ]; then
  cp .env.example .env
fi
if command -v pnpm >/dev/null 2>&1; then
  pnpm i
  echo "==> Starting webapp on http://localhost:3000"
  pnpm run dev
else
  npm i
  echo "==> Starting webapp on http://localhost:3000"
  npm run dev
fi
