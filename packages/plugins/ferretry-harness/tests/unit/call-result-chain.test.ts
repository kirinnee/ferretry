import { afterEach, describe, expect, test } from 'bun:test';
import type { AcpRecord } from '@ferretry/plugin-acp/contract';
import { transcriptEntries } from '../../daemon/lib/transcript.ts';
import { callTool, cleanup, fakeModel, fakeTools, say, spec, world, type World } from '../support/agent-world.ts';

/**
 * ONE TOOL CALL, SEAM BY SEAM, EACH SEAM PINNED TO A LITERAL (a package reaches another only through its contract, so the halves
 * meet in literals that every side pins):
 *
 *  1. the agent's own turn writes `UPDATES` (this file runs the real agent; its `tool_call_update:in_progress` is in it);
 *  2. the ACP plugin's own fold turns `UPDATES` (+ the runner's permission ask) into `RECORDS`
 *     (`acp/tests/unit/session-harness-turn.test.ts` pins the same two literals);
 *  3. `transcriptEntries(RECORDS)` is `ENTRIES` (this file);
 *  4. the chat reads `ENTRIES` (`conversation/tests/unit/reader/app-pairing.test.ts` pins the same literal).
 */
const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.finish().catch(() => undefined);
    cleanup(w.home);
  }
});

const UPDATES =
  '[{"sessionUpdate":"tool_call","toolCallId":"p1","title":"show","kind":"execute","status":"pending","rawInput":{"series":[1]},"_meta":{"ferretry.dev":{"seq":5}}},{"sessionUpdate":"tool_call_update","toolCallId":"p1","status":"in_progress","_meta":{"ferretry.dev":{"seq":6}}},{"sessionUpdate":"tool_call_update","toolCallId":"p1","status":"completed","rawOutput":"chart-result","_meta":{"ferretry.dev":{"seq":7}}}]';
const RECORDS =
  '[{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"tool","seq":5,"id":"p1","title":"show","tool":"execute","status":"pending","input":"{\\"series\\":[1]}"},{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"permission","tool":"show","asked":["Allow once"]},{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"tool-update","seq":6,"id":"p1","status":"in_progress"},{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"tool-update","seq":7,"id":"p1","status":"completed","output":"chart-result"}]';
const ENTRIES =
  '[{"id":"s5:tool","at":"2026-02-01T10:00:00.000Z","role":"tool","text":"show","data":{"tool":"execute","status":"pending","input":"{\\"series\\":[1]}"},"tools":{"calls":["p1"]}},{"id":"s5:permission+1","at":"2026-02-01T10:00:00.000Z","role":"system","text":"Asked to allow: show"},{"id":"s6:tool-update","at":"2026-02-01T10:00:00.000Z","role":"tool","text":"in_progress","data":{"status":"in_progress"},"tools":{"results":["p1"]}},{"id":"s7:tool-update","at":"2026-02-01T10:00:00.000Z","role":"tool","text":"chart-result","data":{"status":"completed"},"tools":{"results":["p1"]}}]';

describe('one tool call, from the agent to the entries the chat reads', () => {
  test('the real agent writes the call, the in_progress update and the real output, each under one call id', async () => {
    const tools = fakeTools([spec('show', 'execute')], async () => ({ ok: true, text: 'chart-result' }));
    const w = world({ model: fakeModel([callTool('show', { series: [1] }), say('done')]), tools });
    worlds.push(w);
    await w.call('initialize', { protocolVersion: 1 });
    const created = await w.call('session/new', { cwd: '/work', mcpServers: [] });
    await w.call('session/prompt', { sessionId: created.result.sessionId, prompt: [{ type: 'text', text: 'go' }] });

    expect(JSON.stringify(w.updates().filter(update => String(update.sessionUpdate).startsWith('tool_call')))).toBe(
      UPDATES,
    );
  });

  test('the records of that turn are read as a call row, a permission row and two results that name the call', () => {
    const entries = transcriptEntries(JSON.parse(RECORDS) as AcpRecord[]);

    expect(JSON.stringify(entries)).toBe(ENTRIES);
    expect(entries.filter(entry => entry.role === 'tool').map(entry => entry.tools)).toEqual([
      { calls: ['p1'] },
      { results: ['p1'] },
      { results: ['p1'] },
    ]);
  });
});
