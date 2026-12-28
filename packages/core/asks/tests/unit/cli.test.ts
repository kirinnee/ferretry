import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import { composeNoticeRequest } from '../../cli/lib/notify.ts';

type Call = { route: string; init?: Parameters<PluginClient['call']>[1] };

function world(
  answers: Record<string, unknown>,
  terminal?: { readonly confirm: (question: string) => Promise<boolean> },
  env?: Record<string, string>,
) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init?: Call['init']) => {
      calls.push({ route, ...(init === undefined ? {} : { init }) });
      const answer = answers[route];
      return typeof answer === 'function' ? (answer as (init?: Call['init']) => unknown)(init) : answer;
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const io: TerminalIo = {
    out: text => void out.push(text),
    err: text => void err.push(text),
    isTty: terminal !== undefined,
  };
  const half = cli.build?.({
    manifest: cli.manifest,
    client,
    io,
    ...(terminal === undefined ? {} : terminal),
    ...(env === undefined ? {} : { env }),
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb = (line: string, invocation: Partial<VerbInvocation> = {}) =>
    (half.verbs as Record<string, (i: VerbInvocation) => Promise<number>>)[line]?.({
      args: [],
      options: {},
      ...invocation,
    }) as Promise<number>;
  return { verb, calls, out, err };
}

describe('fy notify', () => {
  test('raises a plain notice on the ferret’s board and says the phone buzzes only with --buzz', async () => {
    const quiet = world({ 'POST /v1/ferrets/:ferretId/agenda': {} });
    expect(await quiet.verb('notify', { args: ['Build', 'is', 'green'], options: { ferret: 'f1' } })).toBe(0);
    expect(quiet.calls[0]?.init?.params).toEqual({ ferretId: 'f1' });
    expect(quiet.calls[0]?.init?.body).toMatchObject({ notice: true, subject: 'Build is green' });
    expect(quiet.calls[0]?.init?.body).not.toHaveProperty('ping');
    expect(quiet.out.join('')).not.toMatch(/buzz/u);
    const loud = world({ 'POST /v1/ferrets/:ferretId/agenda': {} });
    await loud.verb('notify', { args: ['Deploy needs you'], options: { ferret: 'f1', buzz: true } });
    expect(loud.calls[0]?.init?.body).toMatchObject({ ping: true });
    expect(loud.out.join('')).toMatch(/phone buzzes/u);
  });

  test('says the id the machine gave it', async () => {
    const named = world({ 'POST /v1/ferrets/:ferretId/agenda': { added: 'A12' } });
    await named.verb('notify', { args: ['It is live'], options: { ferret: 'f1' } });
    expect(named.out.join('')).toBe('Sent. It is on the agenda as ^A12.\n');
  });

  test('--no-ack says that the owner has nothing to press; with --buzz it is refused before anything is sent', async () => {
    const told = world({ 'POST /v1/ferrets/:ferretId/agenda': {} });
    expect(await told.verb('notify', { args: ['Build is green'], options: { ferret: 'f1', ack: false } })).toBe(0);
    expect(told.calls[0]?.init?.body).toMatchObject({ notice: true, ack: false });
    const plain = world({ 'POST /v1/ferrets/:ferretId/agenda': {} });
    await plain.verb('notify', { args: ['Build is green'], options: { ferret: 'f1' } });
    expect(plain.calls[0]?.init?.body).not.toHaveProperty('ack');
    const both = world({ 'POST /v1/ferrets/:ferretId/agenda': {} });
    expect(
      await both.verb('notify', { args: ['Build is green'], options: { ferret: 'f1', ack: false, buzz: true } }),
    ).toBe(1);
    expect(both.calls).toHaveLength(0);
    expect(both.err.join('')).toContain('--buzz or --no-ack');
  });

  test('a 409 outcome_unknown on a notice reads the board and says it may have gone through, sending no new id', async () => {
    const refused = Object.assign(new Error('may have happened'), { status: 409, code: 'outcome_unknown' });
    const w = world({
      'POST /v1/ferrets/:ferretId/agenda': () => {
        throw refused;
      },
      'GET /v1/ferrets/:ferretId/agenda': { items: [] },
    });
    expect(await w.verb('notify', { args: ['Build is green'], options: { ferret: 'f1' } })).toBe(1);
    expect(w.calls.map(call => call.route)).toEqual([
      'POST /v1/ferrets/:ferretId/agenda',
      'GET /v1/ferrets/:ferretId/agenda',
    ]);
    expect(w.err.join('')).toContain('Nothing was sent twice');
  });

  test('a 409 in_flight on a notice is sent again under the SAME request id', async () => {
    let first = true;
    const w = world({
      'POST /v1/ferrets/:ferretId/agenda': () => {
        if (first) {
          first = false;
          throw Object.assign(new Error('still applying'), { status: 409, code: 'in_flight' });
        }
        return {};
      },
    });
    expect(await w.verb('notify', { args: ['Build is green'], options: { ferret: 'f1' } })).toBe(0);
    const ids = w.calls.map(call => (call.init?.headers as Record<string, string> | undefined)?.['x-fy-request-id']);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  test('agenda dismiss waits on a 409 in_flight under one id, and says a 409 outcome_unknown out loud', async () => {
    const refusal = (code: string) => Object.assign(new Error(code), { status: 409, code });
    const board = {
      v: 1,
      sessionId: 'f1',
      items: [],
      resolved: [],
      count: 0,
      parseErrors: 0,
      updatedAt: '2026-11-24T12:00:00.000Z',
    };
    let attempts = 0;
    const waits = world(
      {
        'GET /v1/ferrets/:ferretId/agenda': board,
        'POST /v1/ferrets/:ferretId/agenda': () => {
          attempts += 1;
          if (attempts === 1) throw refusal('in_flight');
          return board;
        },
      },
      undefined,
      { FY_SESSION_ID: 'f1' },
    );
    expect(await waits.verb('agenda dismiss <id>', { args: ['A1'], options: {} })).toBe(0);
    const ids = waits.calls
      .filter(call => call.route.startsWith('POST'))
      .map(call => (call.init?.headers as Record<string, string> | undefined)?.['x-fy-request-id']);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    const unknown = world(
      {
        'POST /v1/ferrets/:ferretId/agenda': () => {
          throw refusal('outcome_unknown');
        },
        'GET /v1/ferrets/:ferretId/agenda': board,
      },
      undefined,
      { FY_SESSION_ID: 'f1' },
    );
    await unknown.verb('agenda dismiss <id>', { args: ['A1'], options: {} });
    expect(unknown.err.join('')).toContain('Nothing was sent twice');
  });

  test('C-12 notify honours its documented -s/--session, and falls back to the ferret it runs inside', async () => {
    for (const options of [{ session: 'f2' }, { s: 'f2' }] as Record<string, string>[]) {
      const named = world({ 'POST /v1/ferrets/:ferretId/agenda': {} });
      expect(await named.verb('notify', { args: ['Build is green'], options })).toBe(0);
      expect(named.calls[0]?.init?.params).toEqual({ ferretId: 'f2' });
    }
    const inside = world({ 'POST /v1/ferrets/:ferretId/agenda': {} }, undefined, { FY_SESSION_ID: 'f9' });
    expect(await inside.verb('notify', { args: ['Build is green'] })).toBe(0);
    expect(inside.calls[0]?.init?.params).toEqual({ ferretId: 'f9' });
    // An explicit --session wins over the ferret it runs inside.
    const both = world({ 'POST /v1/ferrets/:ferretId/agenda': {} }, undefined, { FY_SESSION_ID: 'f9' });
    await both.verb('notify', { args: ['Build is green'], options: { session: 'f2' } });
    expect(both.calls[0]?.init?.params).toEqual({ ferretId: 'f2' });
  });

  test('refuses an empty or two-line summary, and a missing ferret, without calling the daemon', async () => {
    const w = world({});
    expect(await w.verb('notify', { args: [], options: { ferret: 'f1' } })).toBe(1);
    expect(await w.verb('notify', { args: ['a\nb'], options: { ferret: 'f1' } })).toBe(1);
    expect(await w.verb('notify', { args: ['x'] })).toBe(1);
    expect(w.calls).toEqual([]);
  });

  test('cuts the card title at a word and keeps the whole summary as the subject', () => {
    const request = composeNoticeRequest(['word '.repeat(30)], {});
    expect(request.title.length).toBeLessThanOrEqual(40);
    expect(request.subject.length).toBeGreaterThan(40);
  });
});

describe('composeNoticeRequest bounds', () => {
  test('refuses a summary or a body longer than the daemon takes, saying how long it was', () => {
    expect(() => composeNoticeRequest(['x'.repeat(241)], {})).toThrow(/the summary is 241 characters; keep it to 240/u);
    expect(() => composeNoticeRequest(['ok'], { body: 'y'.repeat(200_001) })).toThrow(
      /--body is 200001 characters; the most it takes is 200000/u,
    );
  });
});
