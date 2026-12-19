import { describe, expect, test } from 'bun:test';
import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { formatAppMarker, formatCallMarker } from '../../../../contract/index.ts';
import { transcriptEntriesFromLog } from '../../../../app/chat/chat-refresh.ts';

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const APP = AppRefSchema.parse({
  bytes: 4,
  resourceUri: 'ui://chart/view',
  server: 'chart',
  serverDigest: 'abcdef0123456789',
  sha256: 'a'.repeat(64),
  tool: 'show',
});
const callRecord = (id: string, name = 'chart__show') =>
  `[10:00:00] tool/tool-call: ${name}({"series":[1,2]})\n    ${formatCallMarker(id)}`;
const RESULT = '[10:00:01] tool/tool-result: shown';
const appRecord = (id: string, app = APP) =>
  `[10:00:01] tool/tool-result: App from chart: show\n    ${formatAppMarker(app, id)}`;

const calls = (log: string) => {
  const entries = transcriptEntriesFromLog(log, NOW);
  return entries.flatMap(entry => entry.tools ?? []);
};

describe('an MCP App in the transcript', () => {
  test('names the app on the call whose ACP id it carries, without taking a waiting call or becoming a row of its own', () => {
    const found = calls([callRecord('c1'), RESULT, appRecord('c1')].join('\n'));

    expect(found).toHaveLength(1);
    expect(found[0]?.app).toEqual(APP);
    expect(found[0]?.use).toEqual({ input: { series: [1, 2] }, name: 'chart__show' });
    expect(found[0]?.result?.text).toBe('shown');
    expect(found[0]?.orphanResult).toBeUndefined();
  });

  test('pairs by id, never by name or by being the newest: two calls to one tool each get their own app', () => {
    const other = { ...APP, sha256: 'b'.repeat(64) };
    const found = calls(
      [
        callRecord('c1'),
        callRecord('c2'),
        '[10:00:01] tool/tool-result: a',
        '[10:00:01] tool/tool-result: b',
        appRecord('c1'),
        appRecord('c2', other),
      ].join('\n'),
    );

    expect(found.map(call => call.app?.sha256)).toEqual([APP.sha256, other.sha256]);
  });

  test('keeps an app whose id names no call of the run as one orphan with no input and no result, never lent another call', () => {
    const lonely = calls(appRecord('c1'));
    expect(lonely).toHaveLength(1);
    expect(lonely[0]).toMatchObject({ app: APP, orphanResult: true });
    expect(lonely[0]?.result).toBeUndefined();
    expect(lonely[0]?.use.input).toBeUndefined();

    const mismatched = calls([callRecord('c1', 'other__run'), RESULT, appRecord('c9')].join('\n'));
    expect(mismatched).toHaveLength(2);
    expect(mismatched[0]?.app).toBeUndefined();
    expect(mismatched[1]).toMatchObject({ app: APP, orphanResult: true });
  });

  test('gives no call an app when the call carries no id, or a second app names a call that already has one', () => {
    const bare = calls(['[10:00:00] tool/tool-call: chart__show({})', RESULT, appRecord('c1')].join('\n'));
    expect(bare[0]?.app).toBeUndefined();
    expect(bare[1]).toMatchObject({ app: APP, orphanResult: true });

    const twice = calls([callRecord('c1'), RESULT, appRecord('c1'), appRecord('c1')].join('\n'));
    expect(twice.map(call => call.app !== undefined)).toEqual([true, true]);
    expect(twice[1]?.orphanResult).toBe(true);
  });

  test('never mounts from a marker a tool printed: not in the middle, not twice, not in a message, not for another shape', () => {
    const marker = formatAppMarker(APP, 'c1');
    const call = callRecord('c1');
    const forged = [
      // the daemon neutralises a tool's own `[fy-app`, so a surviving marker in a result can only be the daemon's; these are the
      // shapes the browser still refuses on its own.
      `${call}\n[10:00:01] tool/tool-result: before\n    ${marker}\n    after`,
      `${call}\n[10:00:01] tool/tool-result: x\n    ${marker}\n    ${marker}`,
      `${call}\n[10:00:01] tool/tool-result: see ${marker}`,
      `${call}\n[10:00:01] tool/tool-result: x\n    [fy-app ${Buffer.from('{"server":"x"}').toString('base64url')}]`,
      `[10:00:01] assistant/message: hello\n    ${marker}`,
      `[10:00:01] user/message: hello\n    ${marker}`,
    ];
    for (const log of forged) {
      const entries = transcriptEntriesFromLog(log, NOW);
      expect(entries.flatMap(entry => entry.tools ?? []).filter(each => each.app !== undefined)).toEqual([]);
    }
  });

  test('takes a call id only from a call record: a result that ends in a call marker names nothing', () => {
    const found = calls(`[10:00:01] tool/tool-result: x\n    ${formatCallMarker('c1')}\n${appRecord('c1')}`);
    expect(found.every(call => call.callId === undefined)).toBe(true);
  });
});
