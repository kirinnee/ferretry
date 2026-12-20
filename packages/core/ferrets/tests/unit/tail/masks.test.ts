import { describe, expect, test } from 'bun:test';
import type { BusError, BusPayload, BusResult } from '@ferretry/kernel/contract/bus';
import { SWEEP_MS } from '../../../tail/lib/host.ts';
import { type MaskTransport, createMaskSupply } from '../../../tail/lib/remote-masker.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const SECRET = 'sk-secret';
const FILE = '/h/oak.jsonl';
const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await settle();
};
const errorOf = (result: { ok: boolean; error?: BusError }): string =>
  result.ok ? 'ok' : result.error?.code === 'refused' ? `refused:${result.error.reason}` : String(result.error?.code);

/** The daemon's side of `redaction.mask`, which can go away: it replaces the one secret it knows. */
function masking() {
  const state = { down: false, scopes: [] as string[] };
  const transport: MaskTransport = {
    ask: async (ferret, texts): Promise<BusResult<BusPayload>> => {
      state.scopes.push(ferret);
      if (state.down) return { ok: false, error: { code: 'closed', sentence: 'closed' } };
      const masked = texts.map(text => text.replaceAll(SECRET, '***'));
      return { ok: true, value: { masked, partial: masked.map(text => text.slice(0, Math.max(0, text.length - 11))) } };
    },
  };
  const supply = createMaskSupply({ transport });
  const rig = tailRig({ masker: supply });
  return { state, supply, rig };
}

describe('a secret never leaves the Tail host unmasked', () => {
  test('is not readable from the log file, a sync read, a warm window or the stream', async () => {
    const { rig, supply, state } = masking();
    await supply.probe();
    rig.host.start();
    const { peer } = await rig.connect();
    rig.files.append(FILE, line('a', `the key is ${SECRET} ok`) + line('b', 'nothing here'));
    await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE });
    await catchUp();
    const warmed = await peer.call(nextId(), 'tails.warm', { ferretId: 'oak' });
    const read = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
    const streamed: unknown[] = [];
    peer.open('tail.oak' as never, 'none', event => streamed.push(event));
    await catchUp();
    const log = rig.db.raw.query('SELECT * FROM tail_log').all();
    const everything = JSON.stringify({ log, warmed, read, streamed, registers: rig.registers });
    expect(everything).not.toContain(SECRET);
    expect(everything).toContain('the key is *** ok');
    expect(streamed.length).toBeGreaterThan(0);
    // Each ask names whose secrets apply.
    expect(new Set(state.scopes)).toEqual(new Set(['probe', 'oak']));
  });

  test('with no masks the tap holds its place and logs nothing; sync, warm and the stream say nothing until they return, then 0 lost, 0 duplicate', async () => {
    const { rig, supply, state } = masking();
    state.down = true;
    await supply.probe();
    rig.host.start();
    const { peer } = await rig.connect();
    rig.files.append(FILE, line('a', `key ${SECRET}`) + line('b', 'plain'));
    expect(errorOf(await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE }))).toBe(
      'ok',
    );
    await catchUp();
    expect(rig.db.raw.query('SELECT count(*) AS n FROM tail_log').get()).toEqual({ n: 0 });
    expect(errorOf(await peer.call(nextId(), 'tails.warm', { ferretId: 'oak' }))).toBe('refused:masks-unavailable');
    expect(errorOf(await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 }))).toBe(
      'refused:masks-unavailable',
    );
    const streamed: unknown[] = [];
    peer.open('tail.oak' as never, 'none', event => streamed.push(event));
    await catchUp();
    expect(streamed.filter(event => (event as { kind: string }).kind === 'item')).toEqual([]);

    state.down = false;
    await rig.time.advance(SWEEP_MS);
    await catchUp();
    await supply.probe();
    await rig.time.advance(SWEEP_MS);
    await catchUp();
    const rows = rig.db.raw.query('SELECT record_id, body FROM tail_log ORDER BY g').all() as {
      record_id: string;
      body: string;
    }[];
    expect(rows.map(row => row.record_id)).toEqual(['a', 'b']);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(errorOf(await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 }))).toBe('ok');
    expect(errorOf(await peer.call(nextId(), 'tails.warm', { ferretId: 'oak' }))).toBe('ok');
    await catchUp();
    const items = streamed.filter(event => (event as { kind: string }).kind === 'item');
    expect(items).toHaveLength(2);
    expect(JSON.stringify(streamed)).not.toContain(SECRET);
  });

  test('a restart over a log whose saved cursors cannot be checked is refused until the masks are back', async () => {
    const { rig, supply, state } = masking();
    await supply.probe();
    rig.host.start();
    const first = await rig.connect();
    rig.files.append(FILE, line('a', 'one'));
    await first.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE });
    await catchUp();
    const host = await rig.restart('boot-2');
    host.start();
    state.down = true;
    await supply.probe();
    const second = await rig.connect(host);
    expect(
      errorOf(await second.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE })),
    ).toBe('refused:masks-unavailable');
    state.down = false;
    expect(
      errorOf(await second.peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE })),
    ).toBe('ok');
  });
});
