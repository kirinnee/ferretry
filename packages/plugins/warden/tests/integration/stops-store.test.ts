import { describe, expect, test } from 'bun:test';
import { WARDEN_STOP_CHAINS, WARDEN_STOPS } from '../../contract/index.ts';
import { StopsFileSchema } from '../../contract/stops-state.ts';
import { StateStops } from '../../daemon/adapters/stops-store.ts';
import { parseStopsMemory, reportStop } from '../../daemon/lib/stop-points.ts';
import { StopSchema } from '../../contract/stops.ts';
import { wardenState } from '../support/kernel.ts';

const T0 = Date.parse('2026-12-25T10:00:00.000Z');
const stop = (extra: object = {}) =>
  StopSchema.parse({
    key: 'warden:ended:made-up',
    kind: 'stopped',
    by: 'warden',
    at: '2026-12-25T10:00:00.000Z',
    ferrets: [{ id: 'worker', name: 'worker' }],
    sentence: 'worker was stuck for an hour.',
    canDo: ['start it again'],
    tellLeads: 'ended|login-a|3',
    ownerHasItem: true,
    ...extra,
  });
const memoryOf = (...stops: ReturnType<typeof stop>[]) =>
  stops.reduce((memory, each) => reportStop(memory, each, T0).memory, parseStopsMemory(undefined));

describe('the stop store over the real state port: stops.json keeps its shape, the chain facts have a file of their own', () => {
  test('writes stops.json without the two facts and stop-chains.json with them, and reads them back together', async () => {
    const state = wardenState();
    const store = new StateStops(state);

    await store.write(memoryOf(stop(), stop({ key: 'warden:plain', tellLeads: undefined, ownerHasItem: undefined })));

    const stored = state.folder.raw(WARDEN_STOPS) ?? '';
    expect(stored).not.toContain('tellLeads');
    expect(stored).not.toContain('ownerHasItem');
    expect(StopsFileSchema.safeParse(JSON.parse(stored)).success).toBe(true);
    const chains = JSON.parse(state.folder.raw(WARDEN_STOP_CHAINS) ?? '{}') as { entries: Record<string, unknown> };
    expect(Object.keys(chains.entries)).toEqual(['warden:ended:made-up']);
    const back = parseStopsMemory(await store.read());
    expect(back.points['warden:ended:made-up']?.stop).toMatchObject({
      tellLeads: 'ended|login-a|3',
      ownerHasItem: true,
    });
    expect(back.points['warden:plain']?.stop.tellLeads).toBeUndefined();
  });

  test('a stop-chains.json that is rubbish is one line in the journal and the stops are still read and written', async () => {
    const state = wardenState();
    const notes: string[] = [];
    const store = new StateStops(state, message => notes.push(message));
    await store.write(memoryOf(stop()));
    state.folder.plant(WARDEN_STOP_CHAINS, 'rubbish');

    const back = parseStopsMemory(await store.read());
    await store.write(back);

    expect(Object.keys(back.points)).toEqual(['warden:ended:made-up']);
    expect(back.points['warden:ended:made-up']?.stop.tellLeads).toBeUndefined();
    expect(notes.length).toBeGreaterThan(0);
  });

  test('A5: a damaged small file is made again at the first look, said ONCE, and the facts of the next report are kept', async () => {
    const state = wardenState();
    const notes: string[] = [];
    const store = new StateStops(state, message => notes.push(message));
    await store.write(memoryOf(stop()));
    state.folder.plant(WARDEN_STOP_CHAINS, 'rubbish');

    const first = parseStopsMemory(await store.read());
    await store.read();
    await store.read();
    await store.write(first);
    await store.write(memoryOf(stop()));

    expect(notes).toHaveLength(1);
    expect(state.folder.raw(WARDEN_STOP_CHAINS)).toContain('ended|login-a|3');
    expect(parseStopsMemory(await store.read()).points['warden:ended:made-up']?.stop.tellLeads).toBe('ended|login-a|3');
    expect(notes).toHaveLength(1);
  });

  test('A5: a damaged small file that cannot be made again is said once, not at every look, and never holds up a stop', async () => {
    const state = wardenState();
    const notes: string[] = [];
    const store = new StateStops(state, message => notes.push(message));
    await store.write(memoryOf(stop()));
    state.folder.plant(WARDEN_STOP_CHAINS, 'rubbish');
    (state as { remove: unknown }).remove = async () => {
      throw new Error('read-only folder');
    };

    for (let look = 0; look < 5; look += 1) await store.write(parseStopsMemory(await store.read()));

    expect(Object.keys(parseStopsMemory(await store.read()).points)).toEqual(['warden:ended:made-up']);
    expect(notes).toHaveLength(1);
  });

  test('A5: a fault that may pass by itself (io) or the file of a newer build (higher_format) is never removed, only said once', async () => {
    for (const reason of ['io', 'higher_format'] as const) {
      const state = wardenState();
      const notes: string[] = [];
      const store = new StateStops(state, message => notes.push(message));
      await store.write(memoryOf(stop()));
      let removed = 0;
      (state as { remove: unknown }).remove = async () => {
        removed += 1;
      };
      const real = state.read.bind(state);
      (state as { read: unknown }).read = async (file: { path: string }, ...rest: unknown[]) =>
        file.path === 'stop-chains.json'
          ? { ok: false, error: { file: 'warden/stop-chains.json', reason, sentence: `the file is ${reason}` } }
          : await (real as (...args: unknown[]) => Promise<unknown>)(file, ...rest);

      for (let look = 0; look < 4; look += 1) await store.read();

      expect(removed).toBe(0);
      expect(notes).toEqual([`the file is ${reason}`]);
    }
  });

  test('a small file that cannot be read (the port throws for it) is one line in the journal and the stops are read without facts', async () => {
    const state = wardenState();
    const notes: string[] = [];
    await new StateStops(state).write(memoryOf(stop()));
    const real = state.read.bind(state);
    (state as { read: unknown }).read = async (file: { path: string }, ...rest: unknown[]) => {
      if (file.path === 'stop-chains.json') throw new Error('unreadable');
      return await (real as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    };

    const back = parseStopsMemory(await new StateStops(state, message => notes.push(message)).read());

    expect(Object.keys(back.points)).toEqual(['warden:ended:made-up']);
    expect(back.points['warden:ended:made-up']?.stop.tellLeads).toBeUndefined();
    expect(notes).toEqual(['unreadable']);
  });

  test('a small file that cannot be written never holds up stops.json', async () => {
    const state = wardenState();
    const notes: string[] = [];
    const real = state.update.bind(state);
    (state as { update: unknown }).update = async (file: { path: string }, ...rest: unknown[]) => {
      if (file.path === 'stop-chains.json') throw new Error('disk full');
      return await (real as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    };
    const store = new StateStops(state, message => notes.push(message));

    await store.write(memoryOf(stop()));

    expect(Object.keys(parseStopsMemory(await store.read()).points)).toEqual(['warden:ended:made-up']);
    expect(notes).toEqual(['disk full']);
  });

  test('nothing stored reads as nothing, with no chain file looked for', async () => {
    const store = new StateStops(wardenState());

    expect(await store.read()).toBeUndefined();
  });

  test('a stops.json the port refuses to write is an error of the write, never a silent loss', async () => {
    const state = wardenState();
    const real = state.update.bind(state);
    (state as { update: unknown }).update = async (file: { path: string }, ...rest: unknown[]) =>
      file.path === 'stops.json'
        ? { ok: false, error: { sentence: 'the file is refused' } }
        : await (real as (...args: unknown[]) => Promise<unknown>)(file, ...rest);

    await expect(new StateStops(state).write(memoryOf(stop()))).rejects.toThrow('the file is refused');
  });

  test('an entry whose stop is gone leaves at the next write; a stops.json of the build before reads with no facts', async () => {
    const state = wardenState();
    const store = new StateStops(state);
    await store.write(memoryOf(stop()));
    expect(state.folder.raw(WARDEN_STOP_CHAINS)).toContain('warden:ended:made-up');

    await store.write(parseStopsMemory(undefined));

    expect(state.folder.raw(WARDEN_STOP_CHAINS)).not.toContain('warden:ended:made-up');
    state.folder.plant(WARDEN_STOP_CHAINS, JSON.stringify({ format: 1, entries: {} }));
    const live = state.folder.raw(WARDEN_STOPS) ?? '';
    expect(parseStopsMemory(await store.read())).toEqual(parseStopsMemory(JSON.parse(live)));
  });
});
