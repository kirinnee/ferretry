/**
 * Work wiring E22, the agenda's full-text index on a real `asks.sqlite`: the index follows every write of an ask and its tabs,
 * a search finds by words in the title, body and tabs with its filters, judges every candidate on MASKED text, and answers
 * "more" instead of an error when its read is late.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { AskUnavailableError } from '../../../../daemon/lib/store/ports.ts';
import { AskSearch, ASK_SEARCH_BUDGET_MS } from '../../../../daemon/find/search.ts';
import { searchPlans } from '../../../../daemon/find/search.ts';
import { AskSearchQuerySchema } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { SECRET, seed, setState, write } from '../../../support/daemon/find-rig.ts';
import { vaultLikeRedaction } from '../../../support/daemon/vault-like-scope.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const NOW = '2030-01-01T00:00:00.000Z';
const searcher = (secrets: readonly string[] = [SECRET], store = rig.store(), budgetMs?: number): AskSearch =>
  new AskSearch({ store, clock: { now: () => NOW }, redaction: vaultLikeRedaction(secrets), budgetMs });
const idsOf = async (q: string, more: Record<string, unknown> = {}): Promise<string[]> =>
  (await searcher().search({ q, ...more } as never)).hits.map(hit => hit.ask.id);

describe('the agenda search', () => {
  test('finds an ask by its title, its why, its tabs and its id, and not by what it never said', async () => {
    const [one, two] = await seed(rig, 2, n => ({
      title: n === 1 ? 'Speed up file sync' : 'Other thing',
      why: n === 1 ? 'we want zebra caching' : 'plain',
      ...(n === 2 ? { tabs: [{ name: 'Notes', body: 'the quokka plan' }] } : {}),
    }));
    expect(await idsOf('sync')).toEqual([one as string]);
    expect(await idsOf('zebr')).toEqual([one as string]);
    expect(await idsOf('quokka')).toEqual([two as string]);
    expect(await idsOf(`^${two}`)).toEqual([two as string]);
    expect(await idsOf('wallaby')).toEqual([]);
  });

  test('follows an update of an ask, a change of one of its tabs, and its deletion', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'pangolin', tabs: [{ name: 'T', body: 'ibex' }] }));
    const id = Number(String(ref).slice(1));
    expect(await idsOf('pangolin')).toEqual([ref as string]);
    await write(rig, [{ sql: "UPDATE asks SET title = 'aardvark' WHERE id = ?", params: [id] }]);
    expect(await idsOf('pangolin')).toEqual([]);
    expect(await idsOf('aardvark')).toEqual([ref as string]);
    await write(rig, [{ sql: "UPDATE ask_tabs SET body = 'okapi' WHERE ask_id = ?", params: [id] }]);
    expect(await idsOf('ibex')).toEqual([]);
    expect(await idsOf('okapi')).toEqual([ref as string]);
    await write(rig, [{ sql: 'DELETE FROM ask_tabs WHERE ask_id = ?', params: [id] }]);
    expect(await idsOf('okapi')).toEqual([]);
    await write(rig, [
      { sql: "INSERT INTO ask_tabs (ask_id, tab, ord, body) VALUES (?, 'N', 9, 'gnu')", params: [id] },
    ]);
    expect(await idsOf('gnu')).toEqual([ref as string]);
    await write(rig, [{ sql: 'DELETE FROM asks WHERE id = ?', params: [id] }]);
    expect(await idsOf('aardvark')).toEqual([]);
  });

  test('keeps open asks first-class: the open flag, the closed window and the topic filter', async () => {
    const [openRef, closedRef] = await seed(rig, 2, () => ({ title: 'lemur shared' }));
    await setState(rig, closedRef as string, 'answered');
    expect((await idsOf('lemur')).sort()).toEqual([openRef, closedRef].sort() as string[]);
    expect(await idsOf('lemur', { open: true })).toEqual([openRef as string]);
    expect(await idsOf('lemur', { closedSince: '2999-01-01T00:00:00.000Z' })).toEqual([openRef as string]);
    expect(await idsOf('lemur', { topic: String(closedRef) })).toEqual([closedRef as string]);
    expect(await idsOf('lemur', { topic: 'A999999' })).toEqual([]);
  });

  test('ranks a title match above a match in the body, counts matches, and pages by limit', async () => {
    const refs = await seed(rig, 3, n => ({
      title: n === 3 ? 'marmot first' : 'unrelated',
      why: n === 3 ? 'plain' : 'a marmot is mentioned',
    }));
    const page = await searcher().search({ q: 'marmot', limit: 2 });
    expect(page.hits[0]?.ask.id as string).toBe(refs[2] as string);
    expect(page.hits).toHaveLength(2);
    expect(page).toMatchObject({ total: 3, more: true });
  });

  test('judges every candidate on MASKED text: a secret is no way to find an ask, a word beside it still is', async () => {
    const [ref] = await seed(rig, 1, () => ({ title: 'login', why: `the key is ${SECRET} for the gateway` }));
    expect(await idsOf(SECRET)).toEqual([]);
    expect(await idsOf('gateway')).toEqual([ref as string]);
    const hit = (await searcher().search({ q: 'gateway' })).hits[0];
    expect(hit?.body).not.toContain(SECRET);
    expect(hit?.body).toContain('[masked]');
  });

  test('answers nothing, without reading, for a query with no words', async () => {
    expect(await searcher().search({ q: ' -- ' })).toEqual({ hits: [], total: 0, more: false });
  });

  test('answers "more" and nothing else when the read is late or the worker busy, and fails closed on the rest', async () => {
    const fails = (kind: 'timeout' | 'busy' | 'failed') =>
      searcher(undefined, {
        rows: async () => {
          throw new AskUnavailableError(kind === 'failed' ? { kind, message: 'disk' } : { kind });
        },
      } as never);
    expect(await fails('timeout').search({ q: 'x' })).toEqual({ hits: [], total: 0, more: true });
    expect(await fails('busy').search({ q: 'x' })).toEqual({ hits: [], total: 0, more: true });
    await expect(fails('failed').search({ q: 'x' })).rejects.toBeInstanceOf(AskUnavailableError);
  });

  test('fails closed when the vault cannot open, and passes on an error of its own', async () => {
    await seed(rig, 1, () => ({ title: 'tapir' }));
    const closed = new AskSearch({
      store: rig.store(),
      clock: { now: () => NOW },
      redaction: {
        read: async () => {
          throw new Error('locked');
        },
      },
    });
    expect(await closed.search({ q: 'tapir' }).catch((error: unknown) => error)).toBeInstanceOf(AskUnavailableError);
    const silent = new AskSearch({
      store: rig.store(),
      clock: { now: () => NOW },
      redaction: { read: (async () => undefined) as never },
    });
    expect(await silent.search({ q: 'tapir' }).catch((error: unknown) => error)).toBeInstanceOf(AskUnavailableError);
    const broken = new AskSearch({
      store: rig.store(),
      clock: { now: () => NOW },
      redaction: {
        read: async fn =>
          await fn({
            text: () => {
              throw new RangeError('too large');
            },
          } as never),
      },
    });
    expect(await broken.search({ q: 'tapir' }).catch((error: unknown) => error)).toBeInstanceOf(RangeError);
  });

  test('refuses a query that is not usable', async () => {
    await expect(searcher().search({ q: '' })).rejects.toThrow();
    await expect(searcher().search({ q: 'x', topic: 'F1' } as never)).rejects.toThrow();
  });

  test('puts its budget on both index statements', () => {
    const plans = searchPlans(AskSearchQuerySchema.parse({ q: 'x' }), '"x"*', ASK_SEARCH_BUDGET_MS);
    expect([plans.page.deadlineMs, plans.count.deadlineMs]).toEqual([ASK_SEARCH_BUDGET_MS, ASK_SEARCH_BUDGET_MS]);
  });

  test('names the full-text index in every statement, and never scans the asks table', async () => {
    for (const query of [{}, { open: true }, { closedSince: NOW }, { topic: 'A3' }]) {
      const plans = searchPlans(AskSearchQuerySchema.parse({ q: 'x', ...query }), '"x"*', 400);
      for (const plan of [plans.page, plans.count]) {
        const rows = await rig.db().read<{ detail: string }>(`EXPLAIN QUERY PLAN ${plan.sql}`, plan.params);
        const text = rows.ok ? rows.value.map(row => row.detail).join('\n') : '';
        expect(text).toContain('VIRTUAL TABLE INDEX');
        expect(text).not.toMatch(/SCAN asks\b/u);
      }
    }
  });
});

describe('the agenda search as the service offers it', () => {
  test('is part of every caller’s view, and finds what that view raised', async () => {
    const view = rig.service().view('plugin-a');
    const ref = await view.raise(
      { kind: 'yesno', title: 'Hyrax rollout', why: 'plain', raisedBy: 'daemon' },
      { requestId: 'view-search-1' },
    );
    const answer = await view.search?.({ q: 'hyrax' });
    expect(answer?.hits.map(hit => hit.ask.id)).toEqual([ref]);
  });
});
