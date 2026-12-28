import { describe, expect, test } from 'bun:test';
import cli, { parseAckArgs, renderAck } from '../../cli/index.ts';

type Verbs = Record<string, (invocation: { args: string[]; options: Record<string, unknown> }) => Promise<number>>;

function rig(answer: unknown, fail = false) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { route: string; body: unknown }[] = [];
  const client = {
    call: async (route: string, request: { body?: unknown }) => {
      calls.push({ route, body: request.body });
      if (fail) throw new Error('no daemon');
      return answer;
    },
  };
  const io = { out: (text: string) => out.push(text), err: (text: string) => err.push(text) };
  const verbs = (cli as unknown as { build: (context: unknown) => { verbs: Verbs } }).build({ client, io }).verbs;
  return { verbs, out, err, calls };
}

describe('fy warden ack', () => {
  test('reads the leading numbers, and the rest is the words', () => {
    expect(parseAckArgs(['3', '4', 'I', 'took', 'it'])).toEqual({ numbers: [3, 4], words: 'I took it' });
    expect(parseAckArgs(['just words'])).toEqual({ numbers: [], words: 'just words' });
    expect(parseAckArgs(['0', 'x'])).toEqual({ numbers: [], words: '0 x' });
  });
  test('says what was taken and what was not, and why', () => {
    expect(renderAck({ taken: [1, 2], refused: [{ id: 3, why: 'it is over already' }] })).toBe(
      'Taken over: 1, 2.\nNot taken: 3: it is over already.\n',
    );
    expect(renderAck({ taken: [], refused: [] })).toBe('\n');
    expect(renderAck({ taken: [1, 2], passedUp: [2], refused: [] })).toBe('Taken over: 1.\nPassed up: 2.\n');
  });
  test('asks for the stop and the words before anything is sent', async () => {
    const r = rig({});
    expect(await r.verbs['warden ack']!({ args: ['3'], options: {} })).toBe(2);
    expect(await r.verbs['warden ack']!({ args: ['words only'], options: {} })).toBe(2);
    expect(r.calls).toEqual([]);
    expect(r.err).toHaveLength(2);
  });
  test('sends the take-over, or the pass-up with --needs-owner, and exits 1 only when nothing was taken', async () => {
    const r = rig({ taken: [3], refused: [] });
    expect(await r.verbs['warden ack']!({ args: ['3', 'on', 'it'], options: {} })).toBe(0);
    expect(await r.verbs['warden ack']!({ args: ['3', 'only', 'you'], options: { 'needs-owner': true } })).toBe(0);
    expect(r.calls.map(call => call.body)).toEqual([
      { numbers: [3], outcome: 'handled', words: 'on it' },
      { numbers: [3], outcome: 'needs-owner', words: 'only you' },
    ]);
    expect(r.out[0]).toBe('Taken over: 3.\n');
    const json = rig({ taken: [3], refused: [] });
    expect(await json.verbs['warden ack']!({ args: ['3', 'x'], options: { json: true } })).toBe(0);
    expect(JSON.parse(json.out[0]!)).toEqual({ taken: [3], refused: [] });
    const refused = rig({ taken: [], refused: [{ id: 3, why: 'it was not asked of you' }] });
    expect(await refused.verbs['warden ack']!({ args: ['3', 'x'], options: {} })).toBe(1);
    const broken = rig({}, true);
    expect(await broken.verbs['warden ack']!({ args: ['3', 'x'], options: {} })).toBe(1);
    expect(broken.err[0]).toBe('no daemon\n');
  });
});

describe('fy warden stops', () => {
  const stop = {
    id: 1,
    key: 'warden:stuck:worker',
    state: 'open',
    openedAt: '2026-12-24T20:00:00.000Z',
    asked: [],
    sentence: 'worker was stuck',
  };
  test('lists the open points, or says none waits, or the daemon error', async () => {
    const none = rig({ stops: [] });
    expect(await none.verbs['warden stops']!({ args: [], options: {} })).toBe(0);
    expect(none.out[0]).toBe('No stop is waiting for anybody.\n');
    const some = rig({ stops: [stop] });
    expect(await some.verbs['warden stops']!({ args: [], options: {} })).toBe(0);
    expect(some.out[0]).toContain('1. worker was stuck');
    const json = rig({ stops: [stop] });
    expect(await json.verbs['warden stops']!({ args: [], options: { json: true } })).toBe(0);
    expect(JSON.parse(json.out[0]!).stops).toHaveLength(1);
    const broken = rig({}, true);
    expect(await broken.verbs['warden stops']!({ args: [], options: {} })).toBe(1);
  });
});
