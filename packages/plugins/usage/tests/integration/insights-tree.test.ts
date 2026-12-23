/**
 * `tree` in an Insights answer over the REAL Usage daemon half with a registry that has parents and children: the value is the root
 * of the pack, `{tree=<id>}` keeps a ferret and everything below it, a pack stays whole after its helpers leave the live list (the
 * archive), a ferret caller never sees a root above itself, and the total of the page does not move. Rows are made by the real
 * ingestion pass, not written with a `tree` already in them: faked rows that carried one hid this fault.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import type { AnalyticsResponse } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { message, turn, usage as usageEvent } from '../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  spendFromOffset: 0,
  file: 'file-1',
  checkpoint: 'prefix-1',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [turn(1, 'started'), message(1, 'user', 800), usageEvent(4, { messageId: 'm1' }), turn(5, 'completed')],
};

/** The registry as it is after the archive pass: archived ferrets are no longer LISTED, but the lineage still knows them. */
class ArchivingFerrets extends FakeFerrets {
  readonly #archived = new Set<string>();
  /** When set, the registry cannot list: an Insights read must then answer from the index's rows alone. */
  listFails = false;
  /** How many times the live list was asked for. */
  listCalls = 0;
  archive(...ids: string[]): void {
    for (const id of ids) this.#archived.add(id);
  }
  override async list(filter?: Parameters<FakeFerrets['list']>[0]): Promise<readonly FerretSummary[]> {
    this.listCalls += 1;
    if (this.listFails) throw new Error('the registry cannot list now');
    return (await super.list(filter)).filter(ferret => !this.#archived.has(ferret.id));
  }
}

const PACK = ['lead', 'mid', 'leaf', 'sib'] as const;

async function boot() {
  const ferrets = new ArchivingFerrets();
  const add = (id: string, parent?: string, state: 'stopped' | 'working' = 'stopped'): void => {
    ferrets.add({
      id: ferretId(id),
      state,
      login: 'work',
      ...(parent === undefined ? {} : { parent: ferretId(parent) }),
    });
  };
  add('lead');
  add('mid', 'lead');
  add('leaf', 'mid');
  add('sib', 'lead');
  add('alone');
  // A parent the registry never heard of: the ferret stands as the root of what is known.
  add('orphan', 'ghost');
  // A lead that is running now, with two ended helpers.
  add('runlead', undefined, 'working');
  add('rh1', 'runlead');
  add('rh2', 'runlead');
  // A lead archived before the index wrote its row: no row, and not on the live list.
  add('lead2');
  add('l2a', 'lead2');
  add('l2b', 'lead2');
  ferrets.archive('lead2');
  // A ferret missing in the MIDDLE of a chain: lead3 > gone > kid, "gone" in no row and not listed.
  add('lead3');
  add('gone', 'lead3');
  add('kid', 'gone');
  ferrets.archive('gone');
  const conversation = {
    ...fakeConversation(),
    events: async (_ferret: string, options?: { from?: number }) =>
      ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
  };
  const h = await testHost({
    plugins: [usage],
    gate: new StandInAdmission(request => {
      const caller = request.headers.get('x-test-caller');
      return caller === null ? ownerStanding() : ferretStanding(caller as FerretId);
    }),
    fakes: {
      gate: new FakeGate(),
      ferrets,
      conversation,
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
    },
  });
  await h.runJob('usage-ingest');
  const ask = async (q: string, caller?: string): Promise<AnalyticsResponse> =>
    (
      await h.request('GET', '/v1/usage/insights', {
        query: { q },
        ...(caller === undefined ? {} : { headers: { 'x-test-caller': caller } }),
      })
    ).json<AnalyticsResponse>();
  return { h, ferrets, ask };
}

const lines = (answer: AnalyticsResponse): [string | null | undefined, number][] =>
  answer.kind === 'aggregate' ? answer.results.map(r => [r.labels.tree, r.sessions]) : [];
const idsOf = (answer: AnalyticsResponse): string[] =>
  answer.kind === 'raw' ? answer.results.map(r => r.id).sort() : [];
const sorted = <T extends [string | null | undefined, number]>(rows: T[]): T[] =>
  [...rows].sort((a, b) => String(a[0]).localeCompare(String(b[0])));

describe('GET /v1/usage/insights, tree, over a real registry with parents and children', () => {
  test('groups a pack into one line named after its root, and leaves a ferret that stands alone as its own line', async () => {
    const w = await boot();

    const answer = await w.ask('sum(tokens) by (tree)');

    expect(sorted(lines(answer))).toEqual([
      ['alone', 1],
      ['ghost', 1],
      ['gone', 1],
      ['lead', 4],
      ['lead2', 2],
      ['lead3', 1],
      ['runlead', 2],
    ]);
    await w.h.stop();
  });

  test('keeps a ferret in the middle and what is below it for {tree=<id>}, never its sibling or its lead', async () => {
    const w = await boot();

    const middle = await w.ask('tokens {tree=="mid"}');
    const whole = await w.ask('tokens {tree=="lead"}');
    const grouped = await w.ask('sum(tokens) by (tree) {tree=="mid"}');

    expect(idsOf(middle)).toEqual(['leaf', 'mid']);
    expect(idsOf(whole)).toEqual([...PACK].sort());
    expect(lines(grouped)).toEqual([['lead', 2]]);
    await w.h.stop();
  });

  test("answers {tree=<id>} exactly as the registry's mayTouch does, for every ferret and every lead without a row", async () => {
    const w = await boot();
    const rows = idsOf(await w.ask('tokens'));

    for (const root of [...rows, 'lead2', 'gone', 'runlead']) {
      const found = idsOf(await w.ask(`tokens {tree=="${root}"}`));
      const expected = rows.filter(id => w.ferrets.mayTouch(ferretId(root), ferretId(id))).sort();
      expect(found).toEqual(expected);
    }
    await w.h.stop();
  });

  test('keeps the helpers of a running lead that has no row of its own as one pack', async () => {
    const w = await boot();

    expect(idsOf(await w.ask('tokens {tree=="runlead"}'))).toEqual(['rh1', 'rh2']);
    expect(lines(await w.ask('sum(tokens) by (tree) {tree=="runlead"}'))).toEqual([['runlead', 2]]);
    await w.h.stop();
  });

  test('keeps the helpers of a lead that has no row at all and is not listed: one line named after it, found by its id', async () => {
    const w = await boot();

    expect(lines(await w.ask('sum(tokens) by (tree) {tree=="lead2"}'))).toEqual([['lead2', 2]]);
    expect(idsOf(await w.ask('tokens {tree=="lead2"}'))).toEqual(['l2a', 'l2b']);
    await w.h.stop();
  });

  test('keeps a helper below a ferret missing in the middle of its chain for the lead above it, by the lineage index', async () => {
    const w = await boot();

    expect(idsOf(await w.ask('tokens {tree=="lead3"}'))).toEqual(['kid', 'lead3']);
    // The value of tree is the highest ancestor the rows and the list could reach: the missing ferret.
    expect(lines(await w.ask('sum(tokens) by (tree) {tree=="kid"}'))).toEqual([['gone', 1]]);
    await w.h.stop();
  });

  test('asks the registry for no list when the question neither groups nor filters by tree and lists no rows', async () => {
    const w = await boot();

    const before = w.ferrets.listCalls;
    await w.ask('sum(tokens)');
    await w.ask('count by (model)');
    expect(w.ferrets.listCalls).toBe(before);
    await w.ask('sum(tokens) by (tree)');
    expect(w.ferrets.listCalls).toBe(before + 1);
    await w.ask('tokens');
    expect(w.ferrets.listCalls).toBe(before + 2);
    await w.h.stop();
  });

  test('still answers, from the rows alone, when the registry cannot list', async () => {
    const w = await boot();
    const normal = sorted(lines(await w.ask('sum(tokens) by (tree)')));

    w.ferrets.listFails = true;
    const answer = await w.ask('sum(tokens) by (tree)');

    expect(sorted(lines(answer))).toEqual(normal);
    await w.h.stop();
  });

  test('has the same lines before and after the archive pass takes the lead and its helpers off the live list', async () => {
    const w = await boot();
    const before = sorted(lines(await w.ask('sum(tokens) by (tree)')));
    const beforeMiddle = idsOf(await w.ask('tokens {tree=="mid"}'));

    w.ferrets.archive('lead', 'mid', 'leaf', 'sib');
    const after = sorted(lines(await w.ask('sum(tokens) by (tree)')));
    const afterMiddle = idsOf(await w.ask('tokens {tree=="mid"}'));

    expect(after).toEqual(before);
    expect(after).toContainEqual(['lead', 4]);
    expect(afterMiddle).toEqual(beforeMiddle);
    await w.h.stop();
  });

  test('does not move the total of the page: grouping by tree regroups the same sessions', async () => {
    const w = await boot();

    const plain = await w.ask('sum(tokens)');
    const byTree = await w.ask('sum(tokens) by (tree)');

    const sessions = (a: AnalyticsResponse): number =>
      a.kind === 'aggregate' ? a.results.reduce((s, r) => s + r.sessions, 0) : -1;
    const tokens = (a: AnalyticsResponse): string =>
      a.kind === 'aggregate' ? JSON.stringify(a.results.map(r => r.tokens)) : '';
    expect(sessions(byTree)).toBe(sessions(plain));
    expect(sessions(plain)).toBeGreaterThan(0);
    // The tokens of the groups are the same figures as the one line's: the sum of the parts is the whole.
    expect(byTree.kind === 'aggregate' ? byTree.results.reduce((s, r) => s + (r.tokens.value ?? 0), 0) : -1).toBe(
      plain.kind === 'aggregate' ? plain.results.reduce((s, r) => s + (r.tokens.value ?? 0), 0) : -2,
    );
    expect(tokens(plain)).not.toBe('');
    expect(plain.scope.matched).toBe(byTree.scope.matched);
    await w.h.stop();
  });

  test('gives a ferret caller its own pack below itself only: the root is the highest ancestor it may read, never above it', async () => {
    const w = await boot();

    const raw = await w.ask('tokens', 'mid');
    const grouped = await w.ask('sum(tokens) by (tree)', 'mid');

    expect(idsOf(raw)).toEqual(['leaf', 'mid']);
    expect(raw.kind === 'raw' ? raw.results.map(r => r.tree) : []).toEqual(['mid', 'mid']);
    expect(lines(grouped)).toEqual([['mid', 2]]);
    expect(JSON.stringify(grouped)).not.toContain('"lead"');
    // It cannot reach the pack above it by {tree=}: that root is its lead, which it may not read, so nothing is found.
    expect(idsOf(await w.ask('tokens {tree=="lead"}', 'mid'))).toEqual([]);
    await w.h.stop();
  });

  test('finds a ferret whose parent nobody lists by its own id', async () => {
    const w = await boot();

    expect(idsOf(await w.ask('tokens {tree=="orphan"}'))).toEqual(['orphan']);
    // ... and by the parent it names, which is in no row and no list: it still ends the chain.
    expect(idsOf(await w.ask('tokens {tree=="ghost"}'))).toEqual(['orphan']);
    await w.h.stop();
  });
});
