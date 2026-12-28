import { echoMask } from '@ferretry/core-vault/contract';
import { maskAnswer } from '../../daemon/adapters/file-mask.ts';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
const T = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789'; const around = echoMask([T, 'Bearer ' + T], '[redacted]');
const b64 = (s: string) => (Buffer.from(s).toString('base64').match(/.{1,60}/g) ?? []).join('\n') + '\n';
test('measure', async () => {
  const files = new TextDecoder().decode(Bun.spawnSync(['git', 'ls-files', '*.md'], { cwd: '../../..' }).stdout).trim().split('\n');
  let shown = 0, n = 0, worst = 0; for (const f of files) { const s = readFileSync('../../../' + f, 'utf8'); if (s === '') continue; n++; const a = performance.now(); const o = await maskAnswer(JSON.stringify({ type: 'file', encoding: 'base64', content: b64(s) }), around) as { content: string }; worst = Math.max(worst, performance.now() - a); if (o.content !== '[redacted]') shown++; }
  console.log(`MEAS files=${n} shown=${shown} worst=${worst.toFixed(0)}ms`);
  const all = files.map(f => readFileSync('../../../' + f, 'utf8')).join('\n\n');
  for (const size of [74_000, 200_000, 1_000_000]) for (const r of [1, 2]) { let gap = 0, last = performance.now(), on = true; const tick = () => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; if (on) setImmediate(tick); }; setImmediate(tick); const a = performance.now(); const o = await maskAnswer(JSON.stringify({ type: 'file', encoding: 'base64', content: b64(all.slice(0, size)) }), around) as { content: string }; const ms = performance.now() - a; on = false; console.log(`MEAS ${size} #${r}: ${ms.toFixed(0)}ms, longest stand ${gap.toFixed(0)}ms, shown ${o.content !== '[redacted]'}`); }
}, 600_000);
