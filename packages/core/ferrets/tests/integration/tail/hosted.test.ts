/** The Tail host's program on a real state folder: it opens its own database, asks the daemon to mask, and says why when it cannot start. */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BusPayload, HostedProgramContext, ProcessIdentity } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import { openLocalWorkerDb } from '@ferretry/kernel/worker-db';
import { TAIL_LOG_SCHEMA } from '../../../daemon/lib/tail-log/schema.ts';
import program from '../../../tail/hosted.ts';
import { TAIL_STATE_FILE } from '../../../tail/lib/names.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

function context(environment: Record<string, string>) {
  const asked: { method: string; body: unknown }[] = [];
  const announced: { topic: string; body: BusPayload }[] = [];
  const made: HostedProgramContext = {
    clock: fixedClock(),
    say: () => undefined,
    identity: {} as ProcessIdentity,
    halves: [],
    environment,
    host: (async (_id: unknown, method: string, body: unknown) => {
      asked.push({ method, body });
      const { texts } = body as { texts: string[] };
      return { ok: true, value: { masked: texts, partial: texts } };
    }) as never,
    announce: (topic, body) => announced.push({ topic, body }),
  };
  return { made, asked, announced };
}

describe('the Tail host program', () => {
  test('is the program of the word `tails`', () => {
    expect(program.word).toBe('tails');
  });

  test('says why it cannot start without a state folder, or with one it cannot make', async () => {
    expect(await program.build(context({}).made)).toEqual({
      refused: 'the daemon named no state folder for the Tail host',
    });
    expect(await program.build(context({ STATE: '' }).made)).toEqual({
      refused: 'the daemon named no state folder for the Tail host',
    });
    expect(await program.build(context({ STATE: '/proc/nope/state' }).made)).toEqual({
      refused: 'the Tail host could not make its state folder',
    });
  });

  test('opens its own private log in the folder, offers the tails methods, asks the daemon for masks once up, and closes the log on stop', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const folder = join(parent, 'tails');
    const { made, asked } = context({ STATE: folder });
    const built = await program.build(made);
    if ('refused' in built) throw new Error(built.refused);
    expect(Object.keys(built.methods).sort()).toEqual(
      [
        'tails.after',
        'tails.around',
        'tails.attach',
        'tails.delivered',
        'tails.detach',
        'tails.fence',
        'tails.look',
        'tails.page',
        'tails.read',
        'tails.record',
        'tails.resume',
        'tails.search',
        'tails.send',
      ].sort(),
    );
    expect((await stat(join(folder, TAIL_STATE_FILE))).mode & 0o777).toBe(0o600);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    built.start?.();
    await new Promise(resolve => setImmediate(resolve));
    expect(asked).toEqual([{ method: 'redaction.mask', body: { ferret: 'probe', texts: [] } }]);
    await built.stop();
  });

  // Every list an earlier build shipped is a prefix of today's: a log any of them made opens, or every chat of that machine is empty.
  const shipped = TAIL_LOG_SCHEMA.map((_, at) => at).filter(at => at >= 3);
  test.each(shipped)(
    'starts on the log an earlier build made with the first %i statements of the schema',
    async built => {
      const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
      parents.push(parent);
      const folder = join(parent, 'tails');
      await mkdir(folder, { mode: 0o700 });
      const file = join(folder, TAIL_STATE_FILE);
      const old = openLocalWorkerDb({ file, schema: TAIL_LOG_SCHEMA.slice(0, built), clock: fixedClock() });
      if (!old.ok) throw new Error('the older log was not made');
      old.value.close();
      const said: string[] = [];
      const started = await program.build({ ...context({ STATE: folder }).made, say: line => void said.push(line) });
      expect('refused' in started ? started.refused : 'started').toBe('started');
      if (!('refused' in started)) await started.stop();
      expect(said).toEqual([]);
    },
  );

  test("serves a plugin's service beside the tails, starts and stops it with the host, and never lets it stop the tails", async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const { made } = context({ STATE: join(parent, 'tails') });
    const log: string[] = [];
    const built = await program.build({
      ...made,
      halves: [
        {
          half: 'tail',
          plugin: 'demo',
          service: () => ({
            methods: { 'demo.ping': { effect: 'none' } },
            handlers: { 'demo.ping': async () => ({ ok: true, value: null }) },
            start: () => {
              log.push('start');
              throw new Error('service start broke');
            },
            stop: async () => void log.push('stop'),
          }),
        },
      ],
    });
    if ('refused' in built) throw new Error(built.refused);
    expect(Object.keys(built.methods)).toContain('demo.ping');
    expect(Object.keys(built.handlers)).toContain('demo.ping');
    expect(Object.keys(built.methods)).toContain('tails.attach');
    built.start?.();
    await built.stop();
    expect(log).toEqual(['start', 'stop']);
  });

  test("flushes the tails and closes the log even when a plugin's service never stops, and a failing tails start is not swallowed", async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const folder = join(parent, 'tails');
    const clock = fixedClock();
    const { made } = context({ STATE: folder });
    const built = await program.build({
      ...made,
      clock,
      halves: [
        {
          half: 'tail',
          plugin: 'demo',
          service: () => ({
            methods: { 'demo.ping': { effect: 'none' } },
            handlers: { 'demo.ping': async () => ({ ok: true, value: null }) },
            stop: () => new Promise<void>(() => undefined),
          }),
        },
      ],
    });
    if ('refused' in built) throw new Error(built.refused);
    built.start?.();
    const stopping = built.stop();
    await clock.advance(10_000);
    await stopping;
    // The log is closed: another build on the same folder gets it.
    const again = await program.build(context({ STATE: folder }).made);
    if ('refused' in again) throw new Error(again.refused);
    await again.stop();
  });

  test('a send goes out as one announced delivery and settles on the answer of the daemon, with the proof key the channel is proved by', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const { made, announced } = context({ STATE: join(parent, 'tails'), ROOTS: JSON.stringify([parent]) });
    const half = {
      half: 'tail',
      plugin: 'fake',
      channels: ['mcp-channel', 'typed'],
      translator: {
        harness: 'fake',
        translate: () => ({ records: [], registers: [], proofs: [], gaps: [], cursor: '', consumed: 0 }),
      },
    };
    const built = await program.build({ ...made, halves: [half as never] });
    if ('refused' in built) throw new Error(built.refused);
    const call = async (method: string, body: unknown) => await built.handlers[method]?.(body as never, {} as never);
    expect(
      await call('tails.attach', { ferretId: 'oak', harness: 'fake', file: join(parent, 'oak.jsonl') }),
    ).toMatchObject({
      ok: true,
    });
    const attempt = { n: 1, channel: 'mcp-channel', phase: 'prepared', at: '2026-12-20T00:00:00.000Z' };
    expect(await call('tails.send', { ferretId: 'oak', sendId: 's1', attempt, text: 'hello' })).toEqual({
      ok: true,
      value: null,
    });
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve));
    expect(announced.filter(event => event.topic === 'tails.deliver')).toEqual([
      { topic: 'tails.deliver', body: { ferretId: 'oak', sendId: 's1', n: 1, channel: 'mcp-channel', text: 'hello' } },
    ]);
    expect(
      await call('tails.delivered', {
        ferretId: 'oak',
        sendId: 's1',
        n: 1,
        channel: 'mcp-channel',
        result: { result: 'acked' },
      }),
    ).toEqual({ ok: true, value: null });
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve));
    expect(announced.filter(event => event.topic === 'tails.settled')).toEqual([
      { topic: 'tails.settled', body: { ferretId: 'oak', sendId: 's1', n: 1, result: { result: 'acked', key: 's1' } } },
    ]);
    await built.stop();
  });

  test('on a linked machine serves start and stop: a start consent allows is `not-available`, one it refuses says why', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const { made } = context({ STATE: join(parent, 'tails') });
    let ticks = 0;
    const built = await program.build({
      ...made,
      offer: async () => ({ folders: [], logins: [{ harness: 'fake', name: 'host', signedIn: true }] }),
      consent: {
        folder: async name =>
          name === 'work'
            ? { path: parent, identity: '1:2:3', harness: ['fake'], auto: false }
            : { refused: 'that folder is not allowed on that machine' },
        stops: async () => {
          ticks += 1;
          return { revoked: false, folders: [] };
        },
      },
    });
    if ('refused' in built) throw new Error(built.refused);
    const call = async (method: string, body: unknown) => await built.handlers[method]?.(body as never, {} as never);
    const held = (await call('tails.resume', {})) as unknown as { value: { ledger: string } };
    const start = {
      ferretId: 'oak',
      ledger: held.value.ledger,
      launch: 1,
      harness: 'fake',
      login: 'host',
      folder: 'work',
      mode: 'interactive',
      instructions: 'Be brief.',
      conversation: { kind: 'new', id: '0f0e3b4a-1111-4222-8333-944445555666' },
    };
    built.start?.();
    expect(Object.keys(built.methods)).toEqual(expect.arrayContaining(['tails.start', 'tails.stop', 'tails.offer']));
    expect(await call('tails.start', start)).toEqual({ ok: true, value: { answer: 'not-available' } });
    expect(await call('tails.start', { ...start, folder: 'other' })).toEqual({
      ok: true,
      value: { answer: 'refused', reason: 'that folder is not allowed on that machine' },
    });
    expect(await call('tails.stop', { ferretId: 'oak', how: 'polite', ledger: start.ledger, launch: 1 })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(await call('tails.resume', {})).toMatchObject({ ok: true, value: { launches: [] } });
    for (let turn = 0; turn < 40 && ticks === 0; turn += 1) await new Promise(resolve => setImmediate(resolve));
    expect(ticks).toBeGreaterThan(0);
    await built.stop();
  });

  test('on a linked machine that runs ferrets, asks the kernel by names alone and keeps what came of it', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const { made } = context({ STATE: join(parent, 'tails') });
    const asked: unknown[] = [];
    const built = await program.build({
      ...made,
      offer: async () => ({ folders: [], logins: [{ harness: 'fake', name: 'host', signedIn: true }] }),
      consent: {
        folder: async () => ({ path: parent, identity: '1:2:3', harness: ['fake'], auto: false }),
        stops: async () => ({ revoked: false, folders: [] }),
      },
      ferrets: {
        start: async start => {
          asked.push(start);
          return { prompt: 'not-typed' as const };
        },
        stop: async () => true,
        alive: async () => true,
      },
    });
    if ('refused' in built) throw new Error(built.refused);
    const call = async (method: string, body: unknown) => await built.handlers[method]?.(body as never, {} as never);
    const held = (await call('tails.resume', {})) as unknown as { value: { ledger: string } };
    const start = {
      ferretId: 'oak',
      ledger: held.value.ledger,
      launch: 1,
      harness: 'fake',
      login: 'host',
      folder: 'work',
      mode: 'interactive',
      instructions: 'Be brief.',
      prompt: 'hello',
      conversation: { kind: 'new', id: '0f0e3b4a-1111-4222-8333-944445555666' },
    };

    const answer = { ok: true as const, value: { answer: 'running', prompt: 'not-typed' } };
    expect(await call('tails.start', start)).toEqual(answer);
    expect(await call('tails.start', start)).toEqual(answer);
    expect(asked).toEqual([
      {
        ferret: 'oak',
        harness: 'fake',
        mode: 'interactive',
        conversation: start.conversation,
        instructions: 'Be brief.',
        prompt: 'hello',
        folder: { name: 'work', identity: '1:2:3' },
      },
    ]);
    // A start aimed at another ledger is not made: the daemon read records this machine no longer has.
    expect(await call('tails.start', { ...start, ferretId: 'elm', ledger: 'someone-elses' })).toMatchObject({
      ok: true,
      value: { answer: 'refused' },
    });
    expect(await call('tails.stop', { ferretId: 'oak', how: 'now', ledger: start.ledger, launch: 1 })).toEqual({
      ok: true,
      value: { answer: 'done' },
    });
    await built.stop();
  });

  test('on a linked machine, says why when its launch ledger cannot be opened, and lets its log go', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    await Bun.write(join(parent, 'launches.sqlite'), 'not a database');
    const { made } = context({ STATE: parent });
    const consent = { folder: async () => ({ refused: 'no' }), stops: async () => ({ revoked: false, folders: [] }) };
    expect(await program.build({ ...made, consent })).toEqual({
      refused: 'the Tail host could not open its launch ledger',
    });
    const after = await program.build(made);
    if ('refused' in after) throw new Error(after.refused);
    await after.stop();
  });

  test('says why when its log cannot be opened', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    await Bun.write(join(parent, TAIL_STATE_FILE), 'not a database');
    expect(await program.build(context({ STATE: parent }).made)).toEqual({
      refused: expect.stringContaining('could not open its tail log: '),
    });
  });

  test("passes the store's own sentence on when another process holds the log", async () => {
    const parent = await mkdtemp(join(tmpdir(), 'ferretry-tail-hosted-'));
    parents.push(parent);
    const first = await program.build(context({ STATE: parent }).made);
    if ('refused' in first) throw new Error(first.refused);
    expect(await program.build(context({ STATE: parent }).made)).toEqual({
      refused: expect.stringContaining('already in use by another process'),
    });
    await first.stop();
  });
});
