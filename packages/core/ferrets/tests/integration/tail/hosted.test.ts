/** The Tail host's program on a real state folder: it opens its own database, asks the daemon to mask, and says why when it cannot start. */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BusPayload, HostedProgramContext, ProcessIdentity } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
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
        'tails.look',
        'tails.page',
        'tails.read',
        'tails.record',
        'tails.resume',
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
