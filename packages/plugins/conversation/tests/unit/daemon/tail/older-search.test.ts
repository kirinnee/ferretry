import { describe, expect, test } from 'bun:test';
import { aboutItemText } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TailOlderResult, TailRecord, TailSearchQuery, TailSearchView } from '@ferretry/core-ferrets/contract';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { device, fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { CONVERSATION_STATE } from '../../../../contract/index.ts';
import daemon from '../../../../daemon/index.ts';
import { searchPattern } from '../../../../contract/search-pattern.ts';
import {
  type OlderDeps,
  SEARCH_LOOKS,
  searchOf,
  SNIPPET_CHARS,
  snippetOf,
  type StoredMasks,
} from '../../../../daemon/lib/tail/older.ts';
import { memoryStatePort } from '../../../support/state.ts';
import { record } from './support.ts';

const SECRET = 'sk-live-77aa';
const LATE = 'tok-added-later-91';
const MARK = '[secret:API_KEY]';

/** A read-time mask that knows SECRET and LATE (a secret added AFTER the rows were stored), as the redaction writes its marker. */
const masks: StoredMasks = {
  text: async text => text.split(SECRET).join(MARK).split(LATE).join('[secret:LATE]'),
  heldBack: text => {
    for (const secret of [SECRET, LATE])
      for (let held = Math.min(text.length, secret.length - 1); held > 0; held -= 1)
        if (secret.startsWith(text.slice(text.length - held))) return held;
    return 0;
  },
};

const view = (
  records: readonly TailRecord[],
  more: { epoch: number; seq: number } | null = null,
): TailOlderResult<TailSearchView> => ({
  ok: true,
  value: { records, more, scanned: records.length },
});
const depsOf = (search: OlderDeps['search']): OlderDeps => ({
  search,
  page: async () => ({ ok: false, why: 'host-down', sentence: 's' }),
  after: async () => ({ ok: false, why: 'host-down', sentence: 's' }),
  around: async () => ({ ok: false, why: 'host-down', sentence: 's' }),
  record: async () => ({ ok: false, why: 'host-down', sentence: 's' }),
});

describe('searchOf: a hit in a reply to an agenda item', () => {
  const item = {
    id: 'A5',
    title: 'Which bed first',
    questions: [
      {
        question: 'Which bed gets planted first, and with what?',
        choices: [
          { id: 'ferns', label: 'Ferns' },
          { id: 'tulips', label: 'Tulips' },
        ],
      },
    ],
  };
  const hitsFor = async (text: string, q: string): Promise<readonly string[]> => {
    const found = await searchOf(
      depsOf(async () => view([record(3, { kind: 'user', text })])),
      'f1',
      { q, who: 'all', tools: false },
      masks,
    );
    if (!found.ok) throw new Error('refused');
    return found.value.hits.map(hit => hit.snippet);
  };

  test('a match in the words the person typed is shown from those words', async () => {
    const text = aboutItemText(item, 'only the front row please');
    expect(await hitsFor(text, 'front row')).toEqual(['only the front row please']);
  });

  test('a match only in the question or a choice is still found, shown as that line with the title before it', async () => {
    const text = aboutItemText(item, 'only the front row please');
    expect(await hitsFor(text, 'tulips')).toEqual(['Which bed first: The choices: Ferns | Tulips']);
    expect(await hitsFor(text, 'planted first')).toEqual([
      'Which bed first: What you asked: Which bed gets planted first, and with what?',
    ]);
  });

  test('in a turn of two replies a hit in the SECOND’s choice stands behind the second’s title', async () => {
    const second = {
      id: 'A6',
      title: 'Mulch',
      questions: [
        {
          question: 'Which mulch?',
          choices: [
            { id: 'bark', label: 'Bark' },
            { id: 'straw', label: 'Straw' },
          ],
        },
      ],
    };
    const text = `${aboutItemText(item, 'ok')}\n\n${aboutItemText(second, 'bark please')}`;
    expect(await hitsFor(text, 'straw')).toEqual(['Mulch: The choices: Bark | Straw']);
  });

  test('a message that is no reply is cut around the match as it always was', async () => {
    expect(await hitsFor('we planted tulips', 'tulips')).toEqual(['we planted tulips']);
  });
});

describe('searchOf: the daemon masks, then matches', () => {
  test('a hit carries the record id, version, kind, time and a snippet of the MASKED words; newest first as given', async () => {
    const deps = depsOf(async () =>
      view([
        record(9, { text: 'we then deployed the build', at: '2026-11-07T09:00:00Z' as never }),
        record(4, { text: 'an earlier DEPLOY note', kind: 'user' }),
      ]),
    );
    const found = await searchOf(deps, 'f1', { q: 'deploy', who: 'all', tools: false }, masks);
    if (!found.ok) throw new Error('refused');
    expect(found.value).toEqual({
      v: 1,
      ferret: 'f1',
      hits: [
        {
          recordId: 'r9',
          version: { epoch: 1, seq: 9 },
          kind: 'assistant-text',
          snippet: 'we then deployed the build',
          at: '2026-11-07T09:00:00Z',
        },
        { recordId: 'r4', version: { epoch: 1, seq: 4 }, kind: 'user', snippet: 'an earlier DEPLOY note' },
      ],
      more: null,
      scanned: 2,
    });
  });

  test('a secret in the raw body is never a hit, and a snippet never holds it; the marker is what shows', async () => {
    const deps = depsOf(async () => view([record(5, { text: `the key is ${SECRET} so keep it` })]));
    for (const q of [SECRET, SECRET.slice(0, 8), 'live-77', 'sk-live-77aa so']) {
      const found = await searchOf(deps, 'f1', { q, who: 'all', tools: false }, masks);
      expect([q, found.ok && found.value.hits]).toEqual([q, []]);
    }
    const around = await searchOf(deps, 'f1', { q: 'the key is', who: 'all', tools: false }, masks);
    if (!around.ok) throw new Error('refused');
    expect(around.value.hits).toHaveLength(1);
    expect(JSON.stringify(around.value)).not.toContain(SECRET);
    expect(around.value.hits[0]?.snippet).toBe(`the key is ${MARK} so keep it`);
  });

  test('a secret registered AFTER the row was written is masked at read time too', async () => {
    const deps = depsOf(async () => view([record(2, { text: `token ${LATE} was pasted` })]));
    const hit = await searchOf(deps, 'f1', { q: 'token', who: 'all', tools: false }, masks);
    expect(hit.ok && hit.value.hits[0]?.snippet).toBe('token [secret:LATE] was pasted');
    const miss = await searchOf(deps, 'f1', { q: LATE, who: 'all', tools: false }, masks);
    expect(miss.ok && miss.value.hits).toEqual([]);
  });

  test('the host keeps rows the mask then clears: the daemon follows `more` for a few looks while it has no hit, then stops', async () => {
    const asked: TailSearchQuery['before'][] = [];
    const deps = depsOf(async (_f, query) => {
      asked.push(query.before);
      const at = query.before?.seq ?? 100;
      return view([record(at - 1, { text: `only ${SECRET}` })], { epoch: 1, seq: at - 1 });
    });
    const found = await searchOf(deps, 'f1', { q: SECRET, who: 'all', tools: false }, masks);
    if (!found.ok) throw new Error('refused');
    expect(asked).toHaveLength(SEARCH_LOOKS);
    expect(found.value).toMatchObject({ hits: [], more: `1.${100 - SEARCH_LOOKS}`, scanned: SEARCH_LOOKS });
    // A look that finds a hit stops there, and `more` is where the host's look ended.
    let calls = 0;
    const hits = depsOf(async () => {
      calls += 1;
      return view(calls === 1 ? [record(7, { text: `only ${SECRET}` })] : [record(3, { text: 'a real hit' })], {
        epoch: 1,
        seq: calls === 1 ? 7 : 3,
      });
    });
    const second = await searchOf(hits, 'f1', { q: 'hit', who: 'all', tools: false }, masks);
    expect(second.ok && { hits: second.value.hits.map(hit => hit.recordId), more: second.value.more }).toEqual({
      hits: ['r3'],
      more: '1.3',
    });
  });

  test('who and tools choose the kinds asked of the host; `before` is passed on', async () => {
    const seen: TailSearchQuery[] = [];
    const deps = depsOf(async (_f, query) => {
      seen.push(query);
      return view([]);
    });
    await searchOf(deps, 'f1', { q: 'x', who: 'me', tools: false }, masks);
    await searchOf(deps, 'f1', { q: 'x', who: 'agent', tools: false }, masks);
    await searchOf(deps, 'f1', { q: 'x', who: 'all', tools: true, before: { epoch: 2, seq: 5 } }, masks);
    expect(seen.map(query => [...query.kinds])).toEqual([
      ['user'],
      ['assistant-text'],
      ['user', 'assistant-text', 'tool-call', 'tool-result'],
    ]);
    expect(seen.map(query => query.before)).toEqual([undefined, undefined, { epoch: 2, seq: 5 }]);
  });

  test('a failure of the host is the failure of the search, never an empty answer', async () => {
    const deps = depsOf(async () => ({ ok: false, why: 'masks-unavailable', sentence: 'not ready' }));
    expect(await searchOf(deps, 'f1', { q: 'x', who: 'all', tools: false }, masks)).toEqual({
      ok: false,
      why: 'masks-unavailable',
      sentence: 'not ready',
    });
  });

  test('a spoken turn is searched as its words: a voice marker is never a match', async () => {
    const spoken = '(voice) hello there';
    const deps = depsOf(async () => view([record(3, { kind: 'user', text: spoken })]));
    const words = await searchOf(deps, 'f1', { q: 'hello', who: 'all', tools: false }, masks);
    expect(words.ok && words.value.hits).toHaveLength(1);
    const marker = await searchOf(deps, 'f1', { q: '(voice', who: 'all', tools: false }, masks);
    expect(marker.ok && marker.value.hits).toEqual([]);
  });
});

describe('searchPattern: the test that decides a hit folds case the way the host prefilter does', () => {
  test('an ASCII letter matches only its ASCII case: never the Kelvin sign or the long s', () => {
    expect(searchPattern('kernel').test('Kernel panic')).toBe(true);
    expect(searchPattern('kernel').test('\u212Aernel panic')).toBe(false);
    expect(searchPattern('stone').test('\u017Ftone')).toBe(false);
    expect(searchPattern('STONE').test('a stone')).toBe(true);
  });
  test('letters beyond ASCII still fold: é/É, Σ/σ, and the query is a literal, never a pattern', () => {
    expect(searchPattern('ÉCOLE').test('une école')).toBe(true);
    expect(searchPattern('café').test('CAFÉ')).toBe(true);
    expect(searchPattern('ΣΟΦΟΣ').test('σοφοσ')).toBe(true);
    expect(searchPattern('a.c').test('abc')).toBe(false);
    expect(searchPattern('a.c').test('xA.Cx')).toBe(true);
  });
});

describe('snippetOf: about 160 characters on code points, never inside a secret marker', () => {
  test('a short text is shown whole; a long one is cut around the match with an ellipsis where it was cut', () => {
    expect(snippetOf('short words', 6, 5)).toBe('short words');
    const long = `${'a'.repeat(300)} NEEDLE ${'b'.repeat(300)}`;
    const snippet = snippetOf(long, long.indexOf('NEEDLE'), 6);
    expect(snippet).toContain('NEEDLE');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect([...snippet].length).toBeLessThanOrEqual(SNIPPET_CHARS + 2 + 40);
    expect([...snippet].length).toBeGreaterThan(SNIPPET_CHARS / 2);
  });

  test('an edge that would fall inside a marker moves out of it: the marker is whole or absent', () => {
    for (let pad = 0; pad < 60; pad += 1) {
      const text = `${'a'.repeat(120 + pad)} hit ${'b'.repeat(8)}${MARK}${'c'.repeat(200)}`;
      const at = text.indexOf('hit');
      const snippet = snippetOf(text, at, 3);
      const opens = (snippet.match(/\[secret:/gu) ?? []).length;
      const whole = (snippet.match(/\[secret:API_KEY\]/gu) ?? []).length;
      expect([pad, opens]).toEqual([pad, whole]);
    }
    const front = `${MARK}${'x'.repeat(200)} hit`;
    const cut = snippetOf(front, front.indexOf('hit'), 3);
    expect(cut).not.toContain('secret:');
    expect(cut).not.toContain('API_KEY');
  });

  test('the stars of a mask as the redaction writes it are shown whole or not at all', () => {
    const stars = '*'.repeat(40);
    for (let pad = 0; pad < 80; pad += 1) {
      const text = `${'a'.repeat(100 + pad)} hit ${'b'.repeat(10)}${stars}${'c'.repeat(200)}`;
      const snippet = snippetOf(text, text.indexOf('hit'), 3);
      const run = snippet.match(/\*+/gu) ?? [];
      expect([pad, run.every(each => each.length === 40)]).toEqual([pad, true]);
    }
  });

  test('masks that touch are one run: an edge never falls between them, so both are shown or neither', () => {
    const pair = '[secret:AAA][secret:BBB]';
    const run = '*'.repeat(700);
    for (let pad = 0; pad < 80; pad += 1) {
      for (const [mask, parts] of [
        [pair, ['[secret:AAA]', '[secret:BBB]']],
        [run, ['*'.repeat(700)]],
      ] as const) {
        const behind = `${'a'.repeat(100 + pad)} hit ${'b'.repeat(10)}${mask}${'c'.repeat(200)}`;
        const ahead = `${'c'.repeat(200)}${mask}${'b'.repeat(10)} hit ${'a'.repeat(100 + pad)}`;
        for (const text of [behind, ahead]) {
          const snippet = snippetOf(text, text.indexOf('hit'), 3);
          const shown = parts.filter(part => snippet.includes(part)).length;
          const stars = (snippet.match(/\*/gu) ?? []).length;
          expect([pad, shown === 0 || shown === parts.length]).toEqual([pad, true]);
          expect([pad, stars === 0 || stars === 700 || mask === pair]).toEqual([pad, true]);
        }
      }
    }
  });

  test('a surrogate pair is never cut in two', () => {
    const text = `${'😀'.repeat(150)} hit ${'😀'.repeat(150)}`;
    const snippet = snippetOf(text, text.indexOf('hit'), 3);
    expect(snippet).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
  });
});

/** The real daemon half on a test host that knows SECRET, over a log of 12 records behind Ferrets' port. */
async function searchable(
  over: { search?: (query: TailSearchQuery) => TailOlderResult<TailSearchView> | undefined } = {},
) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  const asked: TailSearchQuery[] = [];
  const all = Array.from({ length: 12 }, (_, i) =>
    record(i + 1, {
      text: i === 4 ? `the key is ${SECRET} deploy` : i % 3 === 0 ? `deploy step ${i + 1}` : `words ${i + 1}`,
    }),
  );
  Object.assign(ferrets, {
    tailSearch: async (_ferret: string, query: TailSearchQuery): Promise<TailOlderResult<TailSearchView>> => {
      asked.push(query);
      const given = over.search?.(query);
      if (given !== undefined) return given;
      const below = all.filter(item => query.before === undefined || item.version.seq < query.before.seq).reverse();
      return { ok: true, value: { records: below, more: null, scanned: below.length } };
    },
  });
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const build = daemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      return build({ ...ctx, kernel: { ...ctx.kernel, state: memoryStatePort(CONVERSATION_STATE) } });
    },
  } as typeof daemon;
  const host = await testHost({
    plugins: [implementation],
    fakes: { mailbox: new FakeMailbox(), ferrets, asks: new StubAsksV2() },
    clock: fixedClock('2026-11-07T09:00:00Z'),
    secrets: [SECRET],
  });
  return { host, asked };
}
const ask = (
  host: Awaited<ReturnType<typeof searchable>>['host'],
  query: string,
  path = '/v1/ferrets/f1/conversation-search',
) => host.request('GET', path, { as: owner(), query: Object.fromEntries(new URLSearchParams(query)) });
type Answer = { hits: { recordId: string; snippet: string }[]; more: string | null; v: number };

describe('GET /v1/ferrets/:ferretId/conversation-search', () => {
  test('answers newest first with snippets; a secret in the stored text is masked in the answer and never a match', async () => {
    const { host, asked } = await searchable();
    const found = await ask(host, 'q=deploy');
    expect(found.status).toBe(200);
    const answer = found.json<Answer>();
    expect(answer.hits.map(hit => hit.recordId)).toEqual(['r10', 'r7', 'r5', 'r4', 'r1']);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    expect(answer.hits.find(hit => hit.recordId === 'r5')?.snippet).toBe('the key is ************ deploy');
    expect(answer).toMatchObject({ v: 1, more: null });
    expect(asked[0]).toEqual({ text: 'deploy', kinds: ['user', 'assistant-text'], before: undefined });
    const searched = await ask(host, `q=${SECRET}`);
    expect(searched.json<Answer>().hits).toEqual([]);
    // The answer never echoes the words asked: a search for a registered secret hands the secret back nowhere in the body.
    expect(searched.body).not.toContain(SECRET);
    expect(JSON.stringify(searched.json())).not.toContain(SECRET);
    expect(Object.keys(searched.json<Record<string, unknown>>()).sort()).toEqual([
      'ferret',
      'hits',
      'more',
      'scanned',
      'v',
    ]);
    await host.stop();
  });

  test('who, tools and before are passed to the host', async () => {
    const { host, asked } = await searchable();
    await ask(host, 'q=x&who=me&tools=true&before=1.9');
    expect(asked.at(-1)).toEqual({
      text: 'x',
      kinds: ['user', 'tool-call', 'tool-result'],
      before: { epoch: 1, seq: 9 },
    });
    await host.stop();
  });

  test('a query that is not what the route takes is a 400 before anything is read', async () => {
    const { host, asked } = await searchable();
    for (const query of [
      '',
      'q=',
      'q=%20%20',
      `q=${'x'.repeat(201)}`,
      'q=x&who=everyone',
      'q=x&tools=1',
      'q=x&before=1',
      'q=x&before=a.b',
      'q=x&before=1.2.3',
      'q=x&before=-1.2',
    ]) {
      const answer = await ask(host, query);
      expect([query, answer.status]).toEqual([query, 400]);
    }
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('an unknown ferret is a 404 and the host is not asked; a device that may not read ferrets is refused', async () => {
    const { host, asked } = await searchable();
    expect((await ask(host, 'q=x', '/v1/ferrets/ghost/conversation-search')).status).toBe(404);
    const narrowed = await host.request('GET', '/v1/ferrets/f1/conversation-search', {
      as: device('phone', ['terminal.use']),
      query: { q: 'x' },
    });
    expect([401, 403]).toContain(narrowed.status);
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('each failure of the log is said with its word and its sentence', async () => {
    for (const [why, status] of [
      ['host-down', 503],
      ['masks-unavailable', 503],
      ['log-unreadable', 503],
      ['not-on-this-machine', 409],
    ] as const) {
      const { host } = await searchable({ search: () => ({ ok: false, why, sentence: `because ${why}` }) });
      const answer = await ask(host, 'q=x');
      expect([why, answer.status]).toEqual([why, status]);
      expect(answer.json<{ code?: string }>()).toMatchObject({ code: why });
      await host.stop();
    }
  });
});
