import { echoMask, maskJson } from '@ferretry/core-vault/contract';
import { mayHold, maskAnswer, FILE_MASK_LIMITS } from '../../daemon/adapters/file-mask.ts';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
const T = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789'; const around = echoMask([T, 'Bearer ' + T], '[redacted]');
const b64 = (s: string) => (Buffer.from(s).toString('base64').match(/.{1,60}/g) ?? []).join('\n') + '\n';
test('measure', () => {
  const files = new TextDecoder().decode(Bun.spawnSync(['git', 'ls-files', '*.md'], { cwd: '../../..' }).stdout).trim().split('\n');
  for (const window of [8 * 1024, 12 * 1024, 16 * 1024, 32 * 1024]) {
    const limits = { ...FILE_MASK_LIMITS, window, budgetMs: 60_000 };
    const rows: string[] = []; let kept = 0, n = 0, lost: string[] = [], worst = 0, sum = 0;
    for (const f of files) {
      const s = readFileSync('../../../' + f, 'utf8'); if (s.length === 0) continue; n += 1;
      const body = JSON.stringify({ type: 'file', encoding: 'base64', size: s.length, name: f, content: b64(s) });
      const t = performance.now(); const out = maskAnswer(body, around, limits) as { content: string }; const ms = performance.now() - t; sum += ms; worst = Math.max(worst, ms);
      if (out.content !== '[redacted]') kept += 1; else lost.push(`${s.length}${mayHold(b64(s), around, limits) ? ' raw' : ''}${mayHold(s, around, limits) ? ' text' : ''}`);
    }
    console.log(`MEAS window=${window} files=${n} shown=${kept} lost=[${lost.slice(0, 12).join(', ')}] worst=${worst.toFixed(0)}ms sum=${sum.toFixed(0)}ms`);
    const all = files.map(f => readFileSync('../../../' + f, 'utf8')).join('\n\n');
    for (const size of [74_000, 200_000, 1_000_000]) { const s = all.slice(0, size); const c = b64(s); const t = performance.now(); const raw = mayHold(c, around, limits); const t2 = performance.now(); const tx = mayHold(s, around, limits); console.log(`MEAS   ${size}: raw ${raw} ${(t2 - t).toFixed(0)}ms, text ${tx} ${(performance.now() - t2).toFixed(0)}ms`); }
  }
  let old = 0; for (const f of files) { const s = readFileSync('../../../' + f, 'utf8'); try { maskJson(JSON.stringify({ content: b64(s) }), around); old += 1; } catch {} }
  console.log(`MEAS old way shown=${old} of ${files.length}`);
}, 600_000);
