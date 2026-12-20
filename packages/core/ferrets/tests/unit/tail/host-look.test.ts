import { describe, expect, test } from 'bun:test';
import type { BusError } from '@ferretry/kernel/contract/bus';
import { instantFromEpochMs } from '@ferretry/std';
import type { Translator } from '../../../contract/index.ts';
import { LOOK_MAX_AGE_MS, LOOK_TEXT_MAX } from '../../../tail/lib/api.ts';
import { literalMasker } from '../daemon/tail/masking.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const FILE = '/h/oak.jsonl';

/** A harness whose pane says `ASK` while it asks and `IDLE` when it is done: the look says nothing about any other screen. */
const paneTranslator: Translator<never> = {
  harness: 'fake',
  translate: ({ input }) => {
    const none = { records: [], proofs: [], gaps: [], cursor: 'none', consumed: 0 };
    if (input.source === 'transcript')
      return {
        ...none,
        registers: [{ register: 'turn' as const, value: { state: 'working' as const, since: instantFromEpochMs(1) } }],
        consumed: input.bytes.length,
        cursor: String(input.from + input.bytes.length),
      };
    if (input.source !== 'pane') return { ...none, registers: [] };
    if (input.look.includes('BOOM')) throw new Error('cannot read this screen');
    const state = input.look.includes('ASK') ? 'waiting_approval' : input.look.includes('IDLE') ? 'idle' : undefined;
    return {
      ...none,
      registers: state === undefined ? [] : [{ register: 'turn' as const, value: { state, since: input.at } }],
    };
  },
};

const errorOf = (result: { ok: boolean; error?: BusError }): string =>
  result.ok ? 'ok' : result.error?.code === 'refused' ? `refused:${result.error.reason}` : String(result.error?.code);

async function attached() {
  const rig = tailRig({ translators: harness => (harness === 'fake' ? paneTranslator : undefined) });
  rig.host.start();
  const { peer } = await rig.connect();
  rig.files.append(FILE, line('a'));
  await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE });
  for (let turn = 0; turn < 6; turn += 1) await settle();
  const now = () => instantFromEpochMs(rig.time.nowMs());
  const look = (text: string, at = now(), ferretId = 'oak') =>
    peer.call(nextId(), 'tails.look', { ferretId, at, look: text });
  const turnState = () => {
    const held = rig.registers.at(-1);
    return held === undefined ? undefined : JSON.parse(held.registers).turn?.value.state;
  };
  return { rig, peer, look, now, turnState };
}

describe('tails.look: the daemon hands a pane look to the tail it is attached to', () => {
  test('a look is translated like a pane input: its registers are told to the daemon', async () => {
    const { look, turnState, now, rig } = await attached();
    const before = rig.registers.length;

    expect(await look('wants to ASK you')).toEqual({ ok: true, value: null });
    expect(turnState()).toBe('waiting_approval');
    expect(rig.registers.length).toBeGreaterThan(before);

    // a newer look that ends it
    rig.time.advance(1_000);
    expect(await look('IDLE', now())).toEqual({ ok: true, value: null });
    expect(turnState()).toBe('idle');
  });

  test('a look the translator cannot read is refused, and the tail goes on', async () => {
    const { look, turnState } = await attached();
    expect(errorOf(await look('BOOM'))).toBe('refused:look-not-taken');
    expect(await look('IDLE')).toEqual({ ok: true, value: null });
    expect(turnState()).toBe('idle');
  });

  test('a look that says nothing changes nothing and tells nobody', async () => {
    const { look, rig } = await attached();
    const before = rig.registers.length;
    expect(await look('just a screen')).toEqual({ ok: true, value: null });
    expect(rig.registers.length).toBe(before);
  });

  test('a look for a ferret with no tail, a bad body and a look that is too long are refused as values', async () => {
    const { look, peer, now } = await attached();
    expect(errorOf(await look('x', now(), 'ghost'))).toBe('refused:no-tail');
    expect(
      errorOf(await peer.call(nextId(), 'tails.look', { ferretId: 'oak', at: 'not a time', look: 'x' } as never)),
    ).toBe('refused:bad-request');
    expect(errorOf(await look('x'.repeat(LOOK_TEXT_MAX + 1)))).toBe('refused:bad-request');
  });

  test('a look that is older than the host will wait is refused as stale, and nothing is changed', async () => {
    const { look, rig, turnState, now } = await attached();
    const old = instantFromEpochMs(rig.time.nowMs() - LOOK_MAX_AGE_MS - 1);
    expect(errorOf(await look('IDLE', old))).toBe('refused:stale');
    expect(turnState()).not.toBe('idle');
    // one that is just within the age is taken
    const fresh = instantFromEpochMs(rig.time.nowMs() - LOOK_MAX_AGE_MS);
    expect(await look('IDLE', fresh)).toEqual({ ok: true, value: null });
    expect(turnState()).toBe('idle');
    expect(now()).toBeDefined();
  });

  test('a look is not taken while the masks are not ready', async () => {
    const rig = tailRig({
      translators: harness => (harness === 'fake' ? paneTranslator : undefined),
      masker: { ...literalMasker(), ready: () => false },
    });
    rig.host.start();
    const { peer } = await rig.connect();
    rig.files.append(FILE, line('a'));
    await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE });
    const result = await peer.call(nextId(), 'tails.look', {
      ferretId: 'oak',
      at: instantFromEpochMs(rig.time.nowMs()),
      look: 'IDLE',
    });
    expect(errorOf(result)).toBe('refused:masks-unavailable');
  });

  test('a look and a file read of one ferret share one lane: the later arrival wins, never a look taken back in time', async () => {
    const { rig, look, turnState } = await attached();
    // the file said working (since 1 ms); an idle look at "now" is newer than that evidence and wins
    expect(await look('IDLE')).toEqual({ ok: true, value: null });
    rig.files.append(FILE, line('b'));
    for (let turn = 0; turn < 6; turn += 1) await settle();
    // the later file read (stamped 1 ms, arrival now) is dated by its own stamp: older than the look, so the turn stays idle
    expect(turnState()).toBe('idle');
  });

  test('the same look of 50 ferrets every 30 s writes nothing to the log: 0 checkpoints after the first', async () => {
    // Arrange: 50 ferrets, each looked at once (the first look may save its place)
    const rig = tailRig({ translators: harness => (harness === 'fake' ? paneTranslator : undefined) });
    rig.host.start();
    const { peer } = await rig.connect();
    const names = Array.from({ length: 50 }, (_, index) => `ferret-${index}`);
    for (const name of names) {
      rig.files.append(`/h/${name}.jsonl`, line('a'));
      await peer.call(nextId(), 'tails.attach', { ferretId: name, harness: 'fake', file: `/h/${name}.jsonl` });
    }
    for (let turn = 0; turn < 12; turn += 1) await settle();
    const lookAll = async () => {
      for (const name of names)
        await peer.call(nextId(), 'tails.look', {
          ferretId: name,
          at: instantFromEpochMs(rig.time.nowMs()),
          look: 'just a screen',
        });
    };
    await lookAll();
    await rig.time.advance(1_000);
    for (let turn = 0; turn < 6; turn += 1) await settle();
    const written = rig.db.posted.length;

    // Act: ten more rounds, 30 s apart
    for (let round = 0; round < 10; round += 1) {
      await rig.time.advance(30_000);
      await lookAll();
      for (let turn = 0; turn < 3; turn += 1) await settle();
    }

    // Assert
    expect(rig.db.posted).toHaveLength(written);
  });
});
