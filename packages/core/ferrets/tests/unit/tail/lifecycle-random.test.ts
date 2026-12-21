import { expect, test } from 'bun:test';
import type { BusPeer, BusRequestId, BusPayload } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';
import { fixedClock } from '@ferretry/kernel/testing';
import { literalMasker } from '../daemon/tail/masking.ts';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { createTailRoster } from '../../../tail/lib/roster.ts';
import { createTailSupervisor } from '../../../tail/lib/supervisor.ts';
import { line, nextId, settle, tailRig } from './support.ts';

const names = ['oak', 'elm', 'ash', 'fir', 'yew'];
const seeded = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

/** Healthy arrivals and existing readers get a turn even when a different ferret's work cannot finish. */
async function healthyBound(seed: number): Promise<void> {
  const random = seeded(seed ^ 0x5a5a);
  const sick = names[Math.floor(random() * names.length)] as string;
  const healthy = names.filter(name => name !== sick);
  const time = fixedClock();
  let live = [sick];
  const roster = createTailRoster({
    live: () => live.map(ferretId => ({ ferretId, harness: 'fake' })),
    nowMs: time.nowMs,
    after: time.after,
    transcript: async id => (id === sick ? await new Promise<undefined>(() => {}) : { file: `/h/${id}` }),
  });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const looking = roster.tick();
    await settle();
    await time.advance(1_000);
    await looking;
    if (attempt < 9) await time.advance(Math.min(60_000, 1_000 * 2 ** attempt));
  }
  live = [sick, ...healthy];
  const looking = roster.tick();
  await settle();
  await time.advance(1_000);
  const learned = roster
    .list()
    .map(item => item.ferretId)
    .sort();
  live = [];
  await roster.refreshFerret(sick);
  await looking;
  expect(learned).toEqual([...healthy].sort());
  expect(time.pending()).toBe(0);

  let head = 1;
  const gate = Promise.withResolvers<unknown>();
  const peer = {
    call: async (_id: unknown, method: string, body: { ferretId: string; after: number }) => {
      if (method === 'tails.resume')
        return {
          ok: true,
          value: {
            boot: 'invented',
            ferrets: names.map(ferretId => ({
              ferretId,
              epoch: 1,
              seq: ferretId === sick ? 1 : head,
              registers: '{}',
            })),
          },
        };
      if (method === 'tails.detach') return await gate.promise;
      const top = body.ferretId === sick ? 1 : head;
      return {
        ok: true,
        value: {
          gapBefore: false,
          records: Array.from({ length: Math.max(0, top - body.after) }, (_, n) => ({
            recordId: `${body.ferretId}-${body.after + n + 1}`,
            epoch: 1,
            seq: body.after + n + 1,
            kind: 'assistant-text',
            text: 'invented row',
          })),
        },
      };
    },
    onEvent: () => () => {},
    open: () => () => {},
    cancel: () => {},
  } as unknown as BusPeer<TailsApi>;
  const mirror = createTailMirror({ newId: nextId, clock: time });
  await mirror.link(peer);
  mirror.unlink();
  await mirror.detach(sick);
  head = 2;
  const linking = mirror.link(peer);
  await settle();
  await time.advance(1_000);
  await settle();
  const caught = healthy.map(id => mirror.view(id)?.all().at(-1)?.version.seq);
  gate.resolve({ ok: true, value: { epoch: 1, seq: 1 } });
  await linking;
  mirror.unlink();
  expect(caught).toEqual(healthy.map(() => 2));
  expect(time.pending()).toBe(0);
}

for (const seed of [17, 83, 149, 307, 991]) {
  test(`life seed ${seed}: parked readers, lost detach replies and retired stamp generations converge`, async () => {
    await healthyBound(seed);
    const random = seeded(seed);
    const rig = tailRig();
    rig.host.start();
    let conn = await rig.connect();
    let chaos = true;
    let online = true;
    let rows = 0;
    let hostedFiles = new Map<string, string>();
    const wanted = new Map<string, string>();
    const mirror = createTailMirror({ newId: nextId, clock: rig.time });
    const roster = createTailRoster({
      live: () => [...wanted.keys()].map(ferretId => ({ ferretId, harness: 'fake' })),
      nowMs: rig.time.nowMs,
      after: rig.time.after,
      transcript: async id => {
        const file = wanted.get(id);
        if (chaos) {
          const fault = random();
          if (fault < 0.15) return await new Promise<undefined>(() => {});
          if (fault < 0.3) await rig.time.sleep(milliseconds(1_500));
          else if (fault < 0.45) await rig.time.sleep(milliseconds(30));
        }
        return file === undefined ? undefined : { file };
      },
    });
    const peer = (): BusPeer<TailsApi> => {
      const via = conn.peer;
      const attached = hostedFiles;
      return {
        ...via,
        call: async (id: BusRequestId, method: string, body: BusPayload, options: unknown) => {
          const asked = body as { ferretId: string; file: string };
          const file = attached.get(asked?.ferretId);
          if (chaos && method === 'tails.detach' && file !== undefined && random() < 0.6)
            rig.files.append(file, line(`final-${seed}-${++rows}`));
          const answer = await via.call(id, method as never, body as never, options as never);
          if (answer.ok && method === 'tails.attach') attached.set(asked.ferretId, asked.file);
          if (answer.ok && method === 'tails.detach') attached.delete(asked.ferretId);
          if (chaos && random() < 0.3) await rig.time.sleep(milliseconds(30));
          if (chaos && random() < 0.2)
            return { ok: false, error: { code: 'closed', sentence: 'The completed answer was lost.' } };
          return answer;
        },
      } as unknown as BusPeer<TailsApi>;
    };
    const supervisor = createTailSupervisor({ clock: rig.time, mirror, roster, peer });
    const followers = new Map<string, { seen: string[]; unhook: () => void }>();
    const followWindows = (): void => {
      for (const name of names) {
        const window = mirror.view(name);
        if (window === undefined || followers.has(name)) continue;
        const reader = { seen: window.all().map(row => row.recordId), unhook: () => {} };
        reader.unhook = window.subscribe(event => {
          if (event.type === 'reset') reader.seen = [];
          else reader.seen.push(event.record.recordId);
        });
        followers.set(name, reader);
      }
    };
    supervisor.onState('up');
    for (let step = 0; step < 80; step += 1) {
      const name = names[Math.floor(random() * names.length)] as string;
      const pick = random();
      if (pick < 0.5) {
        wanted.set(name, `/h/${name}-${step}.jsonl`);
        void roster.refreshFerret(name);
      } else if (pick < 0.73) {
        wanted.delete(name);
        void roster.refreshFerret(name);
      } else if (pick < 0.85 && online) {
        online = false;
        conn.daemon.close('ended');
        conn.process.close('ended');
        supervisor.onState('restarting');
        await rig.restart(`boot-${step}`);
        rig.host.start();
        hostedFiles = new Map();
      } else if (!online) {
        online = true;
        conn = await rig.connect();
        supervisor.onState('up');
      } else void roster.tick();
      await rig.time.advance(100);
      await settle();
      followWindows();
    }
    chaos = false;
    if (!online) conn = await rig.connect();
    supervisor.onState('up');
    const refreshed = roster.refresh();
    for (let pass = 0; pass < 30; pass += 1) {
      await rig.time.advance(5_000);
      void roster.tick();
      await settle();
      followWindows();
    }
    await refreshed;
    await supervisor.settled();
    const parked = [...followers.keys()].filter(name => !wanted.has(name)).length;
    expect(rig.host.retained()).toEqual({ tails: wanted.size, operations: 0 });
    expect(mirror.retained()).toEqual({ following: wanted.size, detached: 0, parked, lanes: 0 });
    for (const [file, watchers] of rig.files.watched)
      expect(watchers.size).toBe([...wanted.values()].includes(file) ? 1 : 0);
    for (const [name, reader] of followers) {
      const durable = rig.db.raw.query('SELECT record_id FROM tail_log WHERE ferret=? ORDER BY g').all(name) as {
        record_id: string;
      }[];
      expect(reader.seen).toEqual(durable.map(row => row.record_id));
    }
    for (const [name, file] of wanted) {
      expect(rig.files.watched.get(file)?.size).toBe(1);
      const heard: string[] = [];
      const unhook = mirror.view(name)?.subscribe(event => {
        if (event.type === 'record') heard.push(event.record.recordId);
      });
      const record = `probe-${seed}-${name}`;
      rig.files.append(file, line(record));
      await settle();
      await settle();
      expect(heard).toEqual([record]);
      unhook?.();
    }
    for (const name of [...wanted.keys()]) {
      wanted.delete(name);
      void roster.refreshFerret(name);
    }
    await roster.refresh();
    await supervisor.settled();
    await settle();
    for (const reader of followers.values()) reader.unhook();
    expect(rig.host.retained()).toEqual({ tails: 0, operations: 0 });
    expect(mirror.retained()).toEqual({ following: 0, detached: 0, parked: 0, lanes: 0 });
    supervisor.stop();
    conn.daemon.close('ended');
    conn.process.close('ended');
    await rig.host.stop();
    expect(rig.time.pending()).toBe(0);
  });
}

test('a resume that never answers releases its detach fence when the link ends', async () => {
  const resume = Promise.withResolvers<unknown>();
  const time = fixedClock();
  const via = {
    call: async (_id: unknown, method: string) =>
      method === 'tails.resume'
        ? await resume.promise
        : { ok: true, value: method === 'tails.detach' ? { head: null } : null },
    onEvent: () => () => {},
    open: () => () => {},
    cancel: () => {},
  } as unknown as BusPeer<TailsApi>;
  const mirror = createTailMirror({ newId: nextId, clock: time });
  await mirror.attach('oak', 'fake', '/h/oak');
  const linking = mirror.link(via);
  await settle();
  await mirror.detach('oak');
  expect(mirror.retained().detached).toBe(1);
  mirror.unlink();
  expect(mirror.retained()).toEqual({ following: 0, detached: 0, parked: 0, lanes: 0 });
  resume.resolve({
    ok: true,
    value: { boot: 'old', ferrets: [{ ferretId: 'oak', epoch: 1, seq: 1, registers: '{}' }] },
  });
  expect(await linking).toBe(false);
  expect(mirror.retained().following).toBe(0);
  expect(time.pending()).toBe(0);
});

test('a rejected attachment releases its lane and a queued replacement still runs', async () => {
  let first = true;
  const rig = tailRig({}, reader => ({
    ...reader,
    resume: async ferret => {
      if (first) {
        first = false;
        throw new Error('temporary reader failure');
      }
      return await reader.resume(ferret);
    },
  }));
  const { peer } = await rig.connect();
  const attach = (file: string) => peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  const failed = attach('/h/old');
  const replaced = attach('/h/new');
  expect((await failed).ok).toBe(false);
  expect((await replaced).ok).toBe(true);
  await settle();
  expect(rig.files.watched.get('/h/new')?.size).toBe(1);
  expect(rig.host.retained()).toEqual({ tails: 1, operations: 0 });
  await rig.host.stop();
  expect((await attach('/h/after-stop')).ok).toBe(false);
  await settle();
  expect(rig.host.retained()).toEqual({ tails: 0, operations: 0 });
});

test('a failed restored-cursor preparation clears and releases its allocated masker', async () => {
  let failed = false;
  let cleared = 0;
  const released: string[] = [];
  const rig = tailRig({
    masker: {
      ...literalMasker(),
      prepare: async () => !failed,
      done: () => {
        cleared += 1;
      },
      releaseFerret: ferret => {
        released.push(ferret);
      },
    },
  });
  const { peer } = await rig.connect();
  const attach = () => peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: '/h/oak' });
  rig.files.append('/h/oak', line('saved'));
  await attach();
  await settle();
  await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
  failed = true;
  const before = cleared;
  expect((await attach()).ok).toBe(false);
  expect(cleared).toBe(before + 1);
  expect(released).toEqual(['oak', 'oak']);
  await rig.host.stop();
});
