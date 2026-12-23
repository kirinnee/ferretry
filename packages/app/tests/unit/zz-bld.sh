#!/usr/bin/env bash
cd packages/app && bun run build:fy-render-shell > /tmp/uriel-b1.txt 2>&1; bunx vite build > /tmp/uriel-b2.txt 2>&1; echo "vite rc $?"; tail -5 /tmp/uriel-b2.txt | cut -c1-200
ls -la dist/assets | grep -E "webp" ; for f in $(grep -lE "pp-mottle" dist/assets/*.css); do echo "CSS $f $(wc -c < $f)"; grep -oE -- "--pp-(grain|mottle):url\([^)]{0,90}" $f; grep -oE "prefers-reduced-transparency[^{]{0,120}\{" $f | sort | uniq -c; done; grep -oE '(href|src)="[^"]*\.(css|js)"' dist/index.html | head
