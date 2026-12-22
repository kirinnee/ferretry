/**
 * THE MOVE OVER A CARRIED SESSION THAT DROPS (G15 U17). A relayed session is bound to its sockets: when one drops, what was in
 * flight is lost and the app's next call is a NEW session. These drive the real app flow (`carry`) against a real source
 * (`Relocation`) and a real target (`Importer`), with a carrier that dies on a chosen call, and prove the move picks up from
 * the last good chunk instead of starting over.
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { carry, type Machine, MoveStopped, type Progress, review } from '../../../app/lib/move.ts';
import { FERRET } from '../../support/fake-ferrets.ts';
import { targetWorld, type TargetOptions } from '../../support/target.ts';
import { world } from '../../support/world.ts';
import { addUntracked, runOnMemoryGit } from '../../support/memory-git.ts';

runOnMemoryGit();

/** What a dropped session throws: the generated client marks a call that died on the carrier with `carrier: true`. */
const dropped = () => Object.assign(new Error('the session closed'), { carrier: true as const });
const instant = { attempts: 5, wait: async () => undefined };

type Drop = {
  readonly route: string;
  readonly index?: number;
  readonly nth?: number;
  readonly when: 'before' | 'after' | 'during';
};

async function rig(
  options: { readonly drops?: readonly Drop[]; readonly alwaysDrop?: string; readonly target?: TargetOptions } = {},
) {
  const a = await world();
  a.now = Date.now();
  // ~2.5 MB of new, incompressible file: the bundle is several one-megabyte chunks.
  addUntracked(a.fixture, 'big.bin', new Uint8Array(randomBytes(2_500_000)));
  const b = await targetWorld({ ...options.target, nowMs: a.now }, a.fixture.remote);
  const seen: string[] = [];
  const seenCount = new Map<string, number>();
  let holder = 'device:phone';
  const progress: Progress[] = [];
  const pending = [...(options.drops ?? [])];
  const wrap = (
    daemon: string,
    name: string,
    run: (route: string, init: any) => Promise<unknown>,
    who: () => string,
  ): Machine => ({
    daemon,
    name,
    press: async act => await act(),
    client: {
      call: (async (route: string, init: any = {}) => {
        const index = init.params?.index === undefined ? undefined : Number(init.params.index);
        const key = `${route}#${String(index)}`;
        const nth = (seenCount.get(key) ?? 0) + 1;
        seenCount.set(key, nth);
        seen.push(
          `${name}:${route.split(' ')[0]} ${route.split('/').slice(3).join('/')}${index === undefined ? '' : `@${String(index)}`}`,
        );
        const hit = pending.find(drop => drop.route === route && drop.index === index && (drop.nth ?? 1) === nth);
        if (options.alwaysDrop !== undefined && route.includes(options.alwaysDrop)) throw dropped();
        if (hit?.when === 'before') throw dropped();
        const work = run(route, { ...init, holder: who() });
        if (hit?.when === 'during') {
          void work.catch(() => undefined);
          throw dropped();
        }
        const result = await work;
        if (hit?.when === 'after') throw dropped();
        return result;
      }) as Machine['client']['call'],
    },
  });
  const source = wrap(
    a.sourceIdentity.daemonId,
    'A',
    async (route, { params, body, holder: who }) => {
      if (route.endsWith('/preflight')) return await a.relocation.preflight(FERRET, body.offer);
      if (route.endsWith('/export')) return await a.relocation.export(FERRET, body.offer, who);
      if (route.includes('/chunks/')) return a.relocation.chunk(params.exportId, Number(params.index), who);
      if (route.endsWith('/complete')) return await a.relocation.complete(params.exportId, body, who);
      throw new Error(`unexpected source route ${route}`);
    },
    () => holder,
  );
  const target = wrap(
    b.daemonId,
    'B',
    async (route, { params, body, holder: who }) => {
      if (route.endsWith('/offers')) return await b.offers.open(who);
      if (route.endsWith('/preflight')) return await b.importer.preflight(params.offerId, body, who);
      if (route.endsWith('/begin')) return await b.importer.begin(params.offerId, body, who);
      if (route.endsWith('/cancel')) return b.importer.cancel(params.offerId, who) ?? {};
      if (route.startsWith('GET ') && route.endsWith('/chunks')) return b.importer.status(params.offerId, who);
      if (route.startsWith('PUT ')) {
        await b.importer.receive(params.offerId, Number(params.index), Buffer.from(body.chunk, 'base64url'), who);
        return { index: Number(params.index) };
      }
      if (route.endsWith('/outcome')) return b.importer.outcome(params.offerId, who);
      if (route.endsWith('/import')) return await b.importer.import(params.offerId, body, who);
      if (route.endsWith('/start')) return {};
      throw new Error(`unexpected target route ${route}`);
    },
    () => holder,
  );
  const reviewed = await review(FERRET, source, target);
  return {
    a,
    b,
    source,
    target,
    reviewed,
    seen,
    progress,
    as: (next: string) => {
      holder = next;
    },
    go: () => carry(FERRET, source, target, reviewed, { onProgress: step => progress.push(step), resume: instant }),
    puts: () => seen.filter(line => line.startsWith('B:PUT')),
    gets: () => seen.filter(line => line.startsWith('A:GET')),
  };
}

describe('a carried move picks up from the last good chunk', () => {
  test('a drop DURING import polls pending without replaying POST, then completes the original handoff', async () => {
    let release!: () => void;
    const gate = new Promise<void>(done => {
      release = done;
    });
    const r = await rig({
      drops: [{ route: 'POST /v1/relocate/offers/:offerId/import', when: 'during' }],
      target: {
        wrapCheckout: real => ({
          ...real,
          finish: async repo => {
            await gate;
            await real.finish(repo);
          },
        }),
      },
    });
    let polls = 0;
    const moved = await carry(FERRET, r.source, r.target, r.reviewed, {
      resume: {
        attempts: 100_000,
        wait: async () => {
          polls += 1;
          if (polls === 3) release();
          await new Promise(done => setImmediate(done));
        },
      },
    });
    expect(moved.stub).toBe('marked');
    expect(polls).toBeGreaterThanOrEqual(3);
    expect(r.seen.filter(line => line.includes('POST offers/:offerId/import'))).toHaveLength(1);
    expect(r.b.started).toHaveLength(1);
    expect(r.a.movedLedger.size).toBe(1);
  });

  test('restart after commit loses the receipt safely: A remains held, B stopped, neither is started again', async () => {
    const r = await rig({ drops: [{ route: 'POST /v1/relocate/offers/:offerId/import', when: 'after' }] });
    const restarted = await targetWorld({ nowMs: r.a.now }, r.a.fixture.remote);
    const original = r.target.client.call;
    const to: Machine = {
      ...r.target,
      client: {
        call: (async (route: string, init: any) =>
          route.endsWith('/outcome')
            ? restarted.importer.outcome(init.params.offerId, 'device:phone')
            : await original(route as never, init)) as Machine['client']['call'],
      },
    };
    await expect(carry(FERRET, r.source, to, r.reviewed, { resume: instant })).rejects.toBeInstanceOf(MoveStopped);
    expect(r.a.movedLedger.size).toBe(0);
    expect(await r.a.relocation.held(FERRET)).toMatchObject({ held: true });
    expect(r.a.ferrets.calls).not.toContain('resume');
    expect(r.b.started).toHaveLength(1);
    expect(r.b.started[0]?.relocated?.pending).toBe(true);
    expect(r.seen.filter(line => line.includes('POST imports/:ferretId/start'))).toHaveLength(0);
  });

  for (const when of ['before', 'after'] as const)
    test(`a lost import ${when} commit is reconciled before fencing A and starting B`, async () => {
      const r = await rig({ drops: [{ route: 'POST /v1/relocate/offers/:offerId/import', when }] });
      const moved = await r.go();
      expect(moved.stub).toBe('marked');
      expect(r.b.started).toHaveLength(1);
      expect(r.a.movedLedger.size).toBe(1);
      expect(r.seen.filter(line => line.includes('GET offers/:offerId/outcome'))).toHaveLength(1);
      expect(r.seen.filter(line => line.includes('POST imports/:ferretId/start'))).toHaveLength(1);
      expect(r.a.ferrets.calls.filter(call => call === 'resume')).toHaveLength(0);
    });

  test('a session that drops before a chunk reaches the target: that chunk is carried again, none before it', async () => {
    const r = await rig({
      drops: [{ route: 'PUT /v1/relocate/offers/:offerId/chunks/:index', index: 1, when: 'before' }],
    });
    const moved = await r.go();
    expect(moved.stub).toBe('marked');
    expect(r.b.started.length).toBe(1);
    // chunk 0 crossed once; chunk 1 was lost in flight and crossed again; nothing already across was sent again
    expect(r.puts().filter(line => line.endsWith('@0'))).toHaveLength(1);
    expect(r.puts().filter(line => line.endsWith('@1'))).toHaveLength(2);
    expect(r.gets().filter(line => line.endsWith('@0'))).toHaveLength(1);
    expect(
      r.seen.some(line => line.includes('GET') && line.includes('offers/:offerId/chunks') && !line.includes('@')),
    ).toBe(true);
    const resuming = r.progress.find(step => step.resuming !== undefined);
    expect(resuming).toMatchObject({ step: 'carrying', chunk: { done: 1 }, resuming: { attempt: 1, of: 5 } });
  });

  test('a session that drops AFTER the target kept the chunk (the answer was lost): it is not carried twice', async () => {
    const r = await rig({
      drops: [{ route: 'PUT /v1/relocate/offers/:offerId/chunks/:index', index: 1, when: 'after' }],
    });
    await r.go();
    expect(r.b.started.length).toBe(1);
    expect(r.puts().filter(line => line.endsWith('@1'))).toHaveLength(1);
    expect(r.gets().filter(line => line.endsWith('@1'))).toHaveLength(1);
  });

  test('a session that drops while the source hands out a chunk, and again on the next try', async () => {
    const r = await rig({
      drops: [
        { route: 'GET /v1/relocate/exports/:exportId/chunks/:index', index: 2, nth: 1, when: 'before' },
        { route: 'GET /v1/relocate/exports/:exportId/chunks/:index', index: 2, nth: 2, when: 'before' },
      ],
    });
    await r.go();
    expect(r.b.started.length).toBe(1);
    expect(r.gets().filter(line => line.endsWith('@2'))).toHaveLength(3);
    expect(r.puts().filter(line => line.endsWith('@0'))).toHaveLength(1);
    expect(r.progress.filter(step => step.resuming !== undefined).map(step => step.resuming?.attempt)).toEqual([1, 2]);
  });

  test('the move is the same as one that never dropped: A is fenced, B runs once', async () => {
    const r = await rig({
      drops: [{ route: 'PUT /v1/relocate/offers/:offerId/chunks/:index', index: 2, when: 'before' }],
    });
    const moved = await r.go();
    expect(moved.received.ferretId).toBeDefined();
    expect(r.a.movedLedger.size).toBe(1);
    expect(r.b.started.filter(request => request.relocated?.pending === true)).toHaveLength(1);
  });
});

describe('a move that cannot be carried is given up cleanly', () => {
  test('exhausting outcome reconnects leaves A held and the committed B copy stopped, without another import or start', async () => {
    const r = await rig({
      drops: [{ route: 'POST /v1/relocate/offers/:offerId/import', when: 'after' }],
      alwaysDrop: '/outcome',
    });
    await expect(r.go()).rejects.toThrow('the import outcome could not be confirmed');
    expect(r.progress.filter(step => step.step === 'receiving' && step.resuming !== undefined)).toHaveLength(
      instant.attempts,
    );
    expect(r.seen.filter(line => line.includes('POST offers/:offerId/import'))).toHaveLength(1);
    expect(r.seen.filter(line => line.includes('POST imports/:ferretId/start'))).toHaveLength(0);
    expect(r.b.started).toHaveLength(1);
    expect(r.b.started[0]?.relocated?.pending).toBe(true);
    expect(r.a.movedLedger.size).toBe(0);
    expect(await r.a.relocation.held(FERRET)).toMatchObject({ held: true });
    expect(r.a.ferrets.calls).not.toContain('resume');
  });

  test('when the carrier never comes back, the move stops, the target forgets its key and chunks, and A stays held for release', async () => {
    const gone = await rig({ alwaysDrop: 'chunks/:index' });
    await expect(gone.go()).rejects.toBeInstanceOf(MoveStopped);
    expect(gone.seen.some(line => line.includes('POST offers/:offerId/cancel'))).toBe(true);
    expect(gone.b.started).toEqual([]);
    expect(gone.a.movedLedger.size).toBe(0);
  });

  test('a refusal from a machine is not a dropped session: it is not retried', async () => {
    const r = await rig();
    // the target refuses a chunk it cannot trust: another device sends the second chunk
    let first = true;
    const original = r.target.client.call;
    const flipping: Machine = {
      ...r.target,
      client: {
        call: (async (route: string, init: any) => {
          if (route.startsWith('PUT ') && !first) r.as('device:stranger');
          if (route.startsWith('PUT ')) first = false;
          return await original(route as never, init);
        }) as Machine['client']['call'],
      },
    };
    const error = await carry(FERRET, r.source, flipping, r.reviewed, {
      onProgress: step => r.progress.push(step),
      resume: instant,
    }).catch((caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(MoveStopped);
    expect((error as Error).message).toContain('belongs to another device');
    expect(r.progress.some(step => step.resuming !== undefined)).toBe(false);
    expect(r.b.started).toEqual([]);
  });
});

describe('only the device that began a transfer resumes it', () => {
  test('after a drop, a session of a different device is refused and nothing is imported', async () => {
    const r = await rig({
      drops: [{ route: 'PUT /v1/relocate/offers/:offerId/chunks/:index', index: 1, when: 'before' }],
    });
    const wait = async () => r.as('device:stranger');
    const error = await carry(FERRET, r.source, r.target, r.reviewed, { resume: { attempts: 5, wait } }).catch(
      (caught: unknown) => caught as Error,
    );
    expect(error).toBeInstanceOf(MoveStopped);
    expect((error as Error).message).toContain('belongs to another device');
    expect(r.b.started).toEqual([]);
    expect(r.a.movedLedger.size).toBe(0);
  });
});
