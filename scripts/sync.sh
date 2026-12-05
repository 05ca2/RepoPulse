#!/usr/bin/env bash
# 一键同步本地改动到 GitHub 开源仓库（用法：bash scripts/sync.sh "提交说明"）
set -e
MSG="${1:-chore: 同步更新}"
cd "$(dirname "$0")/.."
git add -A
if git diff --cached --quiet; then
  echo "没有需要提交的改动"
else
  git commit -m "$MSG"
fi
git push origin HEAD
echo "已同步到 GitHub: $(gh repo view --json url -q .url)"
