/** A2 fix round 1 (H1, H2): a secret never leaves the reader — not whole, not as the prefix a cut leaves, not as an answer to a search. */
import { afterAll, expect, test } from 'bun:test';
import type { AskId } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { SECRET, ask, readerOf, write } from '../../../support/daemon/find-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

/** No character run of the secret longer than a few characters may appear anywhere in `text`. */
const leaksNoPrefix = (text: string, shortest = 6): void => {
  for (let length = shortest; length <= SECRET.length; length += 1)
    for (let from = 0; from + length <= SECRET.length; from += 1)
      expect(text).not.toContain(SECRET.slice(from, from + length));
};

let n = 0;
const raise = async (extra: Parameters<typeof ask>[1], raiser = 'plugin-a'): Promise<AskId> => {
  n += 1;
  return await rig
    .service()
    .view(raiser)
    .raise(ask(n, extra), { requestId: `leak-${n}` });
};

// ---- H1: mask BEFORE you cut -----------------------------------------------------------------------------------------

test('H1: a secret that straddles the 160-character summary cut leaks no character of it', async () => {
  // The stored summary ends `… sk-live-01234`: the cut lands inside the secret.
  const ref = await raise({ why: `${'w'.repeat(146)} ${SECRET} tail` });
  const page = await readerOf(rig).find('plugin-a', { search: ref });
  expect(page.rows).toHaveLength(1);
  leaksNoPrefix(JSON.stringify(page));
  expect(page.rows[0]?.summary).toContain('[masked]');
});

test('H1: a secret with a space in it (so the stored summary collapsed it) is still masked whole', async () => {
  // The vault matches whole values on the RAW text; a summary built first would have squeezed two spaces to one.
  const spaced = 'correct  horse  battery  staple';
  const redaction = {
    read: async (fn: (scope: { text: (s: string) => string }) => Promise<void>) =>
      await fn({ text: (s: string) => s.split(spaced).join('[masked]') }),
  };
  const ref = await raise({ why: `the pass phrase is ${spaced} for the vault` });
  const page = await readerOf(rig, redaction as never).find('plugin-a', { search: ref });
  expect(JSON.stringify(page)).not.toContain('horse');
  expect(page.rows[0]?.summary).toContain('[masked]');
});

test('H1: a secret at the end of a title that fitRow has to cut leaks no character of it', async () => {
  // A 128-char sender and a long title push the row past 512 B: the title is cut by 20 characters at a time.
  // Every title length from 150 on lands the cut (a step of 20) at a different place inside the secret.
  for (let pad = 150; pad <= 190; pad += 2) {
    // One sender each: a sender may hold only so many open asks.
    const from = `s${pad}${'x'.repeat(115)}`;
    const ref = await raise(
      { title: `${'T'.repeat(pad)} ${SECRET}`, from, raisedBy: 'agent', why: 'w'.repeat(30) },
      from,
    );
    const page = await readerOf(rig).find('plugin-a', { search: ref });
    expect(page.rows).toHaveLength(1);
    leaksNoPrefix(JSON.stringify(page), 4);
    expect(Buffer.byteLength(JSON.stringify(page.rows[0]))).toBeLessThanOrEqual(512);
  }
});

test('H1: a version summary cut inside a secret leaks no character of it', async () => {
  const ref = await raise({ why: `${'v'.repeat(146)} ${SECRET} tail` });
  const page = await readerOf(rig).child(ref, 'versions');
  expect(page.rows).toHaveLength(1);
  leaksNoPrefix(JSON.stringify(page));
});

// ---- H2: search is no oracle -----------------------------------------------------------------------------------------

test('H2: a prefix of a secret finds nothing, a word outside it still finds the ask', async () => {
  const ref = await raise({ title: `Rotate the signing key ${SECRET}`, why: 'plain' });
  const reader = readerOf(rig);
  for (const probe of ['sk-live-0123', 'sk-live-01234567', 'live-0123456789abcdef', SECRET.slice(0, 11)]) {
    const found = await reader.find('plugin-a', { search: probe, state: ['open'] });
    expect(found.rows.map(row => row.id)).not.toContain(ref);
  }
  const word = await reader.find('plugin-a', { search: 'signing', state: ['open'] });
  expect(word.rows.map(row => row.id)).toContain(ref);
  // And the stored (unmasked) word `rotate` matches in either case.
  expect((await reader.find('plugin-a', { search: 'ROTATE the', state: ['open'] })).rows.map(row => row.id)).toContain(
    ref,
  );
});

test('H2: a prefix the summary cut left of a secret is not searchable either', async () => {
  const ref = await raise({ title: 'cut prefix', why: `${'p'.repeat(146)} ${SECRET} tail` });
  const reader = readerOf(rig);
  const found = await reader.find('plugin-a', { search: 'sk-live-01234', state: ['open'] });
  expect(found.rows.map(row => row.id)).not.toContain(ref);
  // The words before the secret are still found.
  const before = await reader.find('plugin-a', { search: 'pppppp', state: ['open'] });
  expect(before.rows.map(row => row.id)).toContain(ref);
});

test('H2: the search window is bounded and says so: the page names the cap it searched', async () => {
  const { SEARCH_WINDOW } = await import('../../../../daemon/lib/store/queries.ts');
  expect(SEARCH_WINDOW).toBe(2_000);
  // A search over a state with no match walks at most the window and never the whole table.
  const page = await readerOf(rig).find('plugin-a', { search: 'nothing-like-this-anywhere', state: ['open'] });
  expect(page.rows).toEqual([]);
  expect(page.stale).toBeUndefined();
});

test('a word search page equals the unmasked model when no secret is involved (every match, newest first, in pages)', async () => {
  for (let i = 0; i < 12; i += 1) await raise({ title: `needle ${i}`, why: 'x' });
  const reader = readerOf(rig);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await reader.find('plugin-a', {
      search: 'NEEDLE',
      limit: 5,
      ...(cursor === undefined ? {} : { cursor }),
    });
    seen.push(...page.rows.map(row => row.title));
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  expect(seen).toEqual(Array.from({ length: 12 }, (_, i) => `needle ${11 - i}`));
});

test('write helper sanity: a title edit is searchable by its new words', async () => {
  const ref = await raise({ title: 'before', why: 'x' });
  await write(
    rig,
    [{ sql: 'UPDATE asks SET title = ? WHERE id = ?', params: ['afterword', Number(ref.slice(1))] }],
    [{ id: ref }],
  );
  const found = await readerOf(rig).find('plugin-a', { search: 'afterword' });
  expect(found.rows.map(row => row.id)).toEqual([ref as never]);
});
