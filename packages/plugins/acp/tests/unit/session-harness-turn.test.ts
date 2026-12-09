import { describe, expect, test } from 'bun:test';
import type { SessionUpdate } from '../../contract/index.ts';
import { FRESH_VIEW, reduce, type SessionEvent, type SessionView } from '../../daemon/lib/session.ts';

const AT = '2026-02-01T10:00:00.000Z';

/**
 * The updates a REAL Ferretry-harness turn writes for one tool call that asks first: `ferretry-harness/tests/unit/call-result-chain.test.ts`
 * runs the agent and pins its own output to this same literal, and pins what `transcriptEntries` makes of the RECORDS below (a
 * package reaches another only through its contract, so the two halves meet in these literals).
 */
const UPDATES = JSON.parse(
  '[{"sessionUpdate":"tool_call","toolCallId":"p1","title":"show","kind":"execute","status":"pending","rawInput":{"series":[1]},"_meta":{"ferretry.dev":{"seq":5}}},{"sessionUpdate":"tool_call_update","toolCallId":"p1","status":"in_progress","_meta":{"ferretry.dev":{"seq":6}}},{"sessionUpdate":"tool_call_update","toolCallId":"p1","status":"completed","rawOutput":"chart-result","_meta":{"ferretry.dev":{"seq":7}}}]',
) as SessionUpdate[];

describe('the session fold over one real Ferretry-harness tool call', () => {
  test('commits the call, the permission ask, the in_progress update and the real output, all under the call id', () => {
    let view: SessionView = FRESH_VIEW;
    const records = [
      { t: 'update', update: UPDATES[0], at: AT, seq: 5 },
      { t: 'asked', at: AT, tool: 'show', labels: ['Allow once'] },
      { t: 'update', update: UPDATES[1], at: AT, seq: 6 },
      { t: 'update', update: UPDATES[2], at: AT, seq: 7 },
    ].flatMap(event => {
      const next = reduce(view, event as SessionEvent);
      view = next.view;
      return [...next.records];
    });

    // The same literal `ferretry-harness/tests/unit/call-result-chain.test.ts` (`RECORDS`) feeds to `transcriptEntries`.
    expect(JSON.stringify(records)).toBe(
      '[{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"tool","seq":5,"id":"p1","title":"show","tool":"execute","status":"pending","input":"{\\"series\\":[1]}"},{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"permission","tool":"show","asked":["Allow once"]},{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"tool-update","seq":6,"id":"p1","status":"in_progress"},{"v":1,"at":"2026-02-01T10:00:00.000Z","kind":"tool-update","seq":7,"id":"p1","status":"completed","output":"chart-result"}]',
    );
  });
});
