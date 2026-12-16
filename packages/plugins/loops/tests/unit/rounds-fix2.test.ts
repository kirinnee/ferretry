import { describe, expect, test } from 'bun:test';
import type { FindingsAnswer, RoundsAnswer, VerdictAnswer } from '../../contract/index.ts';
import { MAX_CHECKPOINT_BYTES, RoundStore } from '../../daemon/lib/round-store.ts';
import { RoundAuthority } from '../../daemon/lib/round-authority.ts';
import { RoundsService } from '../../daemon/lib/rounds-service.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { world } from '../support/world.ts';

/**
 * Review round 2 of the round store (3478): every successful verdict request stamps its row and answers from the stored result,
 * a verdict is refused on a round that is no longer the latest, a checkpoint is bounded and never blocks a reviewer, findings and
 * rulings are read in byte-bounded pages with cursors, a receipt is exactly its own write's ids, and a malformed Unicode word is
 * a 400 at the boundary.
 */

const HEAD = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const TASK = 'F12';
const FINDING = {
  lens: 'rules',
  severity: 'high',
  text: 'the refusal path writes a row',
  evidence: [{ kind: 'test', detail: 'refuses.test.ts: writes nothing' }],
  outsideDiff: false,
};
const READY = { verdict: 'ready', sha: HEAD };
const HELPER = { kind: 'ferret', ferret: 'fy-helper' } as never;

/** A service over the test's OWN store, so a test can stop one of its writes half way (the route's store is the daemon's). */
const serviceOver = (store: RoundStore) =>
  new RoundsService({
    store,
    authority: new RoundAuthority({ roleOf: store.roleOf.bind(store), parentOf: async () => 'fy-lead' }),
  });
/** What a call answers or the status it was refused with. */
const observe = async <T>(run: () => Promise<T>): Promise<{ status: number; body?: T }> => {
  try {
    return { status: 200, body: await run() };
  } catch (error) {
    return { status: (error as { status: number }).status };
  }
};

async function rig() {
  const w = await world();
  const store = new RoundStore(new LoopsStore(w.db), w.db);
  const open = async (n: number, head: string, state: 'reviewing' | 'building' = 'reviewing') => {
    await store.openRound(`open-${String(n)}`, { task: TASK, n, startedAt: 10 + n, headSha: head });
    await store.updateRound(`state-${String(n)}`, TASK, n, { state });
    await store.addRole(`role-${String(n)}`, {
      task: TASK,
      round: n,
      ferret: 'fy-helper',
      role: 'reviewer',
      lead: 'fy-lead',
      startedAt: 11,
    });
  };
  await open(1, HEAD);
  w.as(w.helper);
  const post = (path: string, body: unknown, requestId?: string) =>
    w.host.request('POST', `/v1/rounds/${TASK}/${path}`, {
      body,
      ...(requestId === undefined ? {} : { headers: { 'x-fy-request-id': requestId } }),
    });
  const stamp = (id: string) =>
    w.db.rows<{ result: string }>("SELECT result FROM requests WHERE caller = 'fy-helper' AND request_id = ?", [id]);
  return { w, store, open, post, stamp };
}

describe('every successful verdict request stamps its row and answers from the stored result', () => {
  test('the same word under a fresh id is stamped: its id cannot be reused for a finding, and its retry after judging answers', async () => {
    const { w, store, post, stamp } = await rig();
    expect((await post('verdict', READY, 'v1')).status).toBe(200);
    const again = await post('verdict', READY, 'v2');
    expect(again.status).toBe(200);
    expect(stamp('v2')).toHaveLength(1);
    // the id is spent: a finding under it is a conflict and writes nothing
    expect((await post('findings', { findings: [FINDING] }, 'v2')).status).toBe(409);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(0);
    // and after the round enters judging the exact retry still answers what it was told
    await store.updateRound('judging', TASK, 1, { state: 'judging' });
    const retry = await post('verdict', READY, 'v2');
    expect(retry.status).toBe(200);
    expect(retry.json<VerdictAnswer>()).toEqual(again.json<VerdictAnswer>());
    expect(w.db.rows('SELECT sha FROM verdicts')).toHaveLength(1);
    await w.host.stop();
  });

  test('a call that races the same request answers the FIRST write’s round, not the round it looked at', async () => {
    const { w, store, open, post } = await rig();
    const record = store.recordVerdict.bind(store);
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    let held = false;
    store.recordVerdict = async (...args) => {
      if (!held) {
        held = true;
        entered.resolve();
        await proceed.promise;
      }
      return await record(...args);
    };
    const service = serviceOver(store);
    const slow = observe(() => service.submitVerdict(HELPER, 'same', TASK, READY as never));
    await entered.promise;
    // round 1 closes, round 2 opens at the same commit with this reviewer, and the same request lands there first
    await store.updateRound('closed-1', TASK, 1, { state: 'closed' });
    await open(2, HEAD);
    const fast = await post('verdict', READY, 'same');
    expect(fast.json<VerdictAnswer>().round).toBe(2);
    proceed.resolve();
    const late = await slow;
    expect(late.status).toBe(200);
    expect(late.body?.round).toBe(2);
    expect(w.db.rows("SELECT round FROM verdicts WHERE task = 'F12'")).toEqual([{ round: 2 }]);
    await w.host.stop();
  });

  test('a different word on a commit is final: 409, and it leaves no row and no stamp', async () => {
    const { w, post, stamp } = await rig();
    await post('verdict', READY, 'v1');
    const flip = await post('verdict', { verdict: 'blocked', sha: HEAD }, 'v2');
    expect(flip.status).toBe(409);
    expect(flip.json<{ error: string }>().error).toContain('final');
    expect(stamp('v2')).toHaveLength(0);
    expect(w.db.rows<{ verdict: string }>('SELECT verdict FROM verdicts')).toEqual([{ verdict: 'ready' }]);
    await w.host.stop();
  });
});

describe('a verdict is refused on a round that is no longer the latest', () => {
  test('READY paused after the checks, round 2 opens on a new head: 409, no verdict row, no request stamp', async () => {
    const { w, store, open, stamp } = await rig();
    const record = store.recordVerdict.bind(store);
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    store.recordVerdict = async (...args) => {
      entered.resolve();
      await proceed.promise;
      return await record(...args);
    };
    const slow = observe(() => serviceOver(store).submitVerdict(HELPER, 'late', TASK, READY as never));
    await entered.promise;
    await open(2, NEXT);
    proceed.resolve();
    const late = await slow;
    expect(late.status).toBe(409);
    expect(w.db.rows('SELECT round FROM verdicts')).toHaveLength(0);
    expect(stamp('late')).toHaveLength(0);
    await w.host.stop();
  });
});

describe('a checkpoint is bounded where it is written and never stops a reviewer', () => {
  test('a checkpoint over the bound is refused with a 400 sentence and changes nothing', async () => {
    const { w, store } = await rig();
    const big = { output: 'x'.repeat(1024 * 1024) };
    await expect(store.updateRound('cp-big', TASK, 1, { checkpoint: big })).rejects.toMatchObject({ status: 400 });
    expect(w.db.rows<{ checkpoint: string | null }>('SELECT checkpoint FROM rounds')).toEqual([{ checkpoint: null }]);
    // one just inside the bound is kept, and the round still reads
    const ok = { output: 'y'.repeat(MAX_CHECKPOINT_BYTES - 20) };
    await store.updateRound('cp-ok', TASK, 1, { checkpoint: ok });
    const read = await w.host.request('GET', `/v1/rounds/${TASK}`);
    expect(read.status).toBe(200);
    expect(read.json<RoundsAnswer>().round?.checkpoint).toEqual(ok);
    await w.host.stop();
  });

  test('the bound counts ENCODED bytes: text that is small to count but large to store is refused', async () => {
    const { w, store } = await rig();
    // 30,000 characters of 3 bytes each is under 128 KiB as characters and well over it as bytes
    await expect(
      store.updateRound('cp-wide', TASK, 1, { checkpoint: { output: '界'.repeat(50_000) } }),
    ).rejects.toMatchObject({
      status: 400,
    });
    await w.host.stop();
  });

  test('a reviewer’s write reads the round without its checkpoint: a row too large to read whole cannot stop it', async () => {
    const { w, post } = await rig();
    // planted past the bound (a row an older writer or a hand left): the worker's point read refuses it whole
    w.db.exec('UPDATE rounds SET checkpoint = ?', [JSON.stringify({ output: 'x'.repeat(1024 * 1024) })]);
    expect((await post('findings', { findings: [FINDING] })).status).toBe(200);
    expect((await post('verdict', READY)).status).toBe(200);
    await w.host.stop();
  });
});

const CTRL = '\u0000';
const maximal = (batch: number, at: number) => ({
  ...FINDING,
  text: `r${String(batch)}-${String(at)}`.padEnd(2000, CTRL),
  file: 'src/t'.padEnd(500, CTRL),
  reachPath: 'path'.padEnd(1000, CTRL),
  evidence: Array.from({ length: 5 }, (_v, e) => ({ kind: 'test', detail: `e${String(e)}`.padEnd(2000, CTRL) })),
});

/** What the session counts of one answer: the bytes of its JSON body. */
const bodyBytes = (answer: unknown): number => Buffer.byteLength(JSON.stringify(answer), 'utf8');
const SESSION_LIMIT = 32 * 1024 * 1024;

describe('round show answers in byte-bounded pages, and a cursor reaches every finding and ruling', () => {
  const seed = async (rig_: Awaited<ReturnType<typeof rig>>, findings: number, rulings: number, char: string) => {
    const ids: string[] = [];
    for (let batch = 0; batch * 25 < findings; batch += 1) {
      const sent = Array.from({ length: Math.min(25, findings - batch * 25) }, (_v, at) => ({
        ...maximal(batch, at),
        text: `r${String(batch)}-${String(at)}`.padEnd(2000, char),
        evidence: Array.from({ length: 5 }, (_w, e) => ({ kind: 'test', detail: `e${String(e)}`.padEnd(2000, char) })),
      }));
      const res = await rig_.post('findings', { findings: sent }, `seed-${String(batch)}`);
      expect(res.status).toBe(200);
      ids.push(...res.json<FindingsAnswer>().findings.map(each => each.id));
    }
    for (const [at, id] of ids.slice(0, rulings).entries()) {
      const ruled = await rig_.store.addRuling(`ruling-${String(at)}`, 'fy-lead', TASK, {
        findingId: id,
        round: 1,
        ruledBy: 'lead',
        reason: 'judged'.padEnd(2000, char),
        given: Array.from({ length: 5 }, (_v, e) => ({
          kind: 'test' as const,
          detail: `x${String(e)}`.padEnd(2000, char),
        })),
      });
      expect(ruled.ok).toBe(true);
    }
    return ids;
  };

  const readAll = async (service: RoundsService) => {
    const findings: string[] = [];
    const rulings: string[] = [];
    let query: { findingsAfter?: string; rulingsAfter?: string } = {};
    let pages = 0;
    let widest = 0;
    for (;;) {
      const page = await service.show(TASK, { round: '1', ...query });
      pages += 1;
      widest = Math.max(widest, bodyBytes(page));
      findings.push(...(page.round?.findings ?? []).map(each => each.id));
      rulings.push(...page.rulings.map(each => each.finding.id));
      if (page.more.findings === null && page.more.rulings === null) return { findings, rulings, pages, widest };
      query = { findingsAfter: page.more.findings ?? 'end', rulingsAfter: page.more.rulings ?? 'end' };
    }
  };

  test('200 maximal findings and 130 maximal rulings of escaped control characters: every page fits the session, none is lost', async () => {
    const r = await rig();
    const ids = await seed(r, 200, 130, CTRL);
    const service = new RoundsService({ store: r.store, authority: undefined as never });
    const read = await readAll(service);
    expect(read.findings).toEqual(ids);
    expect(read.rulings).toEqual(ids.slice(0, 130));
    expect(read.pages).toBeGreaterThan(1);
    expect(read.widest).toBeLessThan(SESSION_LIMIT);
    await r.w.host.stop();
  }, 120_000);

  test('a small budget cuts at once, a single row larger than the budget is still taken alone, and a cursor never repeats a row', async () => {
    const r = await rig();
    const ids = await seed(r, 6, 3, 'z');
    for (const budget of [1, 120_000, 400_000]) {
      const service = new RoundsService({
        store: new RoundStore(new LoopsStore(r.w.db), r.w.db, budget),
        authority: undefined as never,
      });
      const read = await readAll(service);
      expect(read.findings).toEqual(ids);
      expect(read.rulings).toEqual(ids.slice(0, 3));
      expect(read.pages).toBeGreaterThan(budget === 400_000 ? 1 : 3);
    }
    await r.w.host.stop();
  }, 60_000);

  test('the route answers pages and refuses a cursor that is not one', async () => {
    const r = await rig();
    await r.post('findings', { findings: [FINDING] });
    const first = await r.w.host.request('GET', `/v1/rounds/${TASK}`);
    expect(first.json<RoundsAnswer>().more).toEqual({ findings: null, rulings: null });
    const get = (query: Record<string, string>) => r.w.host.request('GET', `/v1/rounds/${TASK}`, { query });
    const past = await get({ round: '1', findingsAfter: '1', rulingsAfter: 'end' });
    expect(past.json<RoundsAnswer>().round?.findings).toEqual([]);
    expect((await get({ findingsAfter: '-1' })).status).toBe(400);
    expect((await get({ rulingsAfter: 'soon' })).status).toBe(400);
    expect((await get({ round: '0' })).status).toBe(400);
    await r.w.host.stop();
  });
});

describe('a receipt is exactly the rows of the write it answers', () => {
  test('after the request row expires, the same id on a new submission answers only its own ids', async () => {
    const { w, post, store } = await rig();
    const first = await post('findings', { findings: [FINDING] }, 'reused');
    expect(first.json<FindingsAnswer>().findings).toHaveLength(1);
    // the seven-day sweep removes the request row; the findings stay
    w.db.exec("DELETE FROM requests WHERE caller = 'fy-helper' AND request_id = 'reused'");
    const second = await post(
      'findings',
      { findings: [{ ...FINDING, text: 'a new finding under the same id' }] },
      'reused',
    );
    expect(second.status).toBe(200);
    expect(second.json<FindingsAnswer>().findings).toEqual([{ id: 'fnd-2', issue: 'iss-2' }]);
    // and its own exact retry answers the same one id, not both
    const retry = await post(
      'findings',
      { findings: [{ ...FINDING, text: 'a new finding under the same id' }] },
      'reused',
    );
    expect(retry.json<FindingsAnswer>()).toEqual(second.json<FindingsAnswer>());
    expect(await store.findings(TASK, 1)).toHaveLength(2);
    await w.host.stop();
  });
});

describe('malformed Unicode is a 400 at the word boundary, before any digest', () => {
  const lone = 'proof \ud800 text';
  test.each([
    ['text', { ...FINDING, text: lone }],
    ['file', { ...FINDING, file: `src/${lone}` }],
    ['reach path', { ...FINDING, reachPath: lone }],
    ['issue', { ...FINDING, issue: lone }],
    ['evidence detail', { ...FINDING, evidence: [{ kind: 'test', detail: lone }] }],
  ])('a lone surrogate in a finding’s %s', async (_name, finding) => {
    const { w, post } = await rig();
    // JSON.stringify writes the lone surrogate as an escape, which is exactly what a client can send
    const res = await post('findings', { findings: [finding] }, 'bad-1');
    expect(res.status).toBe(400);
    expect(w.db.rows('SELECT id FROM findings')).toHaveLength(0);
    expect(w.db.rows("SELECT 1 FROM requests WHERE request_id = 'bad-1'")).toHaveLength(0);
    await w.host.stop();
  });

  test('a lone surrogate in a ruling’s words is refused before the digest, and a paired one is kept', async () => {
    const { w, post, store } = await rig();
    await post('findings', { findings: [FINDING] });
    const ruling = (reason: string, id: string, given: { kind: 'test'; detail: string }[] = []) =>
      store.addRuling(id, 'fy-lead', TASK, { findingId: 'fnd-1', round: 1, ruledBy: 'lead', reason, given });
    await expect(ruling('why \udc00', 'r-1')).rejects.toMatchObject({ status: 400 });
    await expect(ruling('fine', 'r-2', [{ kind: 'test', detail: 'x \ud83d' }])).rejects.toMatchObject({ status: 400 });
    expect((await ruling('a face \u{1f600}', 'r-3')).ok).toBe(true);
    await w.host.stop();
  });
});
