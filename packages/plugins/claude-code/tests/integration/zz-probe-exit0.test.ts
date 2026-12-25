import { it } from 'bun:test';
import { runHook } from '../support/signal-hook.ts';

// PROBE (not for a PR): does `exit 0` fed a megabyte through runHook ever fail, and how, alone and under parallel load?
const ASK = '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"},"session_id":"c1"}';
const once = async (size: number) => {
  try {
    const r = await runHook('exit 0', {}, { stdin: `${ASK}${' '.repeat(size)}` });
    return r.code === 0 && r.out + r.err === '' ? 'ok' : `bad code=${r.code} out=${JSON.stringify((r.out + r.err).slice(0, 80))}`;
  } catch (e) {
    return `THROW ${String((e as Error)?.message ?? e).slice(0, 120)}`;
  }
};
it('PROBE alone', async () => {
  for (const size of [1_000, 70_000, 200_000, 1_000_000]) {
    const seen: Record<string, number> = {};
    for (let i = 0; i < 60; i += 1) { const k = await once(size); seen[k] = (seen[k] ?? 0) + 1; }
    console.log(`PROBE alone size=${size} ${JSON.stringify(seen)}`);
  }
}, 120_000);
it('PROBE under load (24 at once, busy loops beside)', async () => {
  const stop = Date.now() + 25_000;
  const burn = () => { while (Date.now() < stop) Math.sqrt(Math.random()); };
  const burners = Array.from({ length: 4 }, () => new Worker(URL.createObjectURL(new Blob([`const stop=${stop};while(Date.now()<stop)Math.sqrt(Math.random());`]))));
  void burn; 
  for (const size of [200_000, 1_000_000]) {
    const seen: Record<string, number> = {};
    for (let round = 0; round < 10; round += 1)
      for (const k of await Promise.all(Array.from({ length: 24 }, () => once(size)))) seen[k] = (seen[k] ?? 0) + 1;
    console.log(`PROBE load size=${size} ${JSON.stringify(seen)}`);
  }
  for (const w of burners) w.terminate();
}, 120_000);
