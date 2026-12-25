import { it } from 'bun:test';
import { runHook } from '../support/signal-hook.ts';

// PROBE (not for a PR): runHook keepOpen ('exit 0' ends before the write) — how often does it throw, and what.
const ASK = '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"},"session_id":"c1"}';
const once = async () => {
  try {
    const r = await runHook('exit 0', {}, { stdin: ASK, keepOpen: true });
    return r.code === 0 ? 'ok' : `bad code=${r.code}`;
  } catch (e) {
    return `THROW ${(e as { code?: string }).code ?? ''} ${String((e as Error)?.message ?? e).slice(0, 100)}`;
  }
};
it('PROBE keepOpen alone and under load', async () => {
  const alone: Record<string, number> = {};
  for (let i = 0; i < 100; i += 1) { const k = await once(); alone[k] = (alone[k] ?? 0) + 1; }
  console.log(`PROBE keepOpen alone ${JSON.stringify(alone)}`);
  const seen: Record<string, number> = {};
  for (let round = 0; round < 10; round += 1)
    for (const k of await Promise.all(Array.from({ length: 40 }, () => once()))) seen[k] = (seen[k] ?? 0) + 1;
  console.log(`PROBE keepOpen load40 ${JSON.stringify(seen)}`);
}, 120_000);
