/**
 * THE ASK READS (G1): `AskReads` is a pass-through of the v2 port with one rule of its own, that an `input` ask says only
 * the fixed sentences in a list, a page, or a child page. Run against the real stub store, so the engine's own refusals
 * (a bad query, a missing ask) are the real ones.
 */
import { describe, expect, test } from 'bun:test';
import {
  AskNotFoundError,
  AskQueryError,
  INPUT_LIST_SUBJECT,
  INPUT_LIST_WHY,
  PLAIN_INPUT_SUBJECT,
  type AsksApiV2,
} from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { AskReads } from '../../../daemon/lib/ask-reads.ts';

const SECRET_WORDS = 'Allow pasting sealed:vercel (40 characters from /home/owner/.env) into PROD_DB_PASSWORD.';
let sequence = 0;
const key = (): { requestId: never; raiseKey: string } => {
  sequence += 1;
  return { requestId: `reads:${String(sequence)}` as never, raiseKey: `test:reads:${String(sequence)}` };
};

const ordinary = async (store: StubAsksV2Store, title: string) =>
  await store.view('daemon').raise({ kind: 'yesno', title, why: 'Ready', raisedBy: 'daemon' }, key());

const pasteCard = async (store: StubAsksV2Store) =>
  await store.view('daemon').raise(
    {
      kind: 'input',
      title: SECRET_WORDS,
      why: SECRET_WORDS,
      context: 'the agent says: paste it',
      raisedBy: 'daemon',
    },
    key(),
  );

function world() {
  const store = new StubAsksV2Store();
  // The words here are what a ferret must never read: no part of Ferretry raises them.
  store.anyWords = true;
  return { store, reads: new AskReads(store.view('agenda')) };
}

describe('find', () => {
  test('lists the rows of the port as they are, and gives an input ask only the fixed sentences', async () => {
    const { store, reads } = world();
    const plain = await ordinary(store, 'Pick a colour');
    const secret = await pasteCard(store);
    const page = await reads.find({});
    const byId = new Map(page.rows.map(row => [row.id as string, row]));
    expect(byId.get(plain as string)?.title).toBe('Pick a colour');
    const covered = byId.get(secret as string);
    expect(covered?.type).toBe('input');
    expect(covered?.title).toBe(INPUT_LIST_SUBJECT);
    expect(covered?.summary).toBe(INPUT_LIST_WHY);
    expect(JSON.stringify(page)).not.toContain('PROD_DB_PASSWORD');
    expect(JSON.stringify(page)).not.toContain('sealed:vercel');
  });

  test('keeps the paging of the port (next cursor) while covering rows', async () => {
    const { store, reads } = world();
    await ordinary(store, 'One');
    await ordinary(store, 'Two');
    const first = await reads.find({ limit: 1 });
    expect(first.rows).toHaveLength(1);
    expect(first.next).not.toBeNull();
    const second = await reads.find({ limit: 1, cursor: first.next as string });
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]?.id).not.toBe(first.rows[0]?.id);
  });

  test('refuses a query the engine refuses before reading, naming the valid values', async () => {
    const { reads } = world();
    const refused = reads.find({ type: ['nonsense'] } as never);
    await expect(refused).rejects.toBeInstanceOf(AskQueryError);
    await expect(refused).rejects.toThrow(/types: /u);
  });

  test('never reads the port for a refused query', async () => {
    let read = 0;
    const reads = new AskReads({
      find: async () => {
        read += 1;
        throw new Error('must not read');
      },
      show: async () => undefined,
      child: async () => {
        throw new Error('must not read');
      },
    } as unknown as Pick<AsksApiV2, 'find' | 'show' | 'child'>);
    await expect(reads.find({ state: ['gone'] } as never)).rejects.toBeInstanceOf(AskQueryError);
    expect(read).toBe(0);
  });
});

describe('show', () => {
  test('reads an ordinary ask whole', async () => {
    const { store, reads } = world();
    const ref = await ordinary(store, 'Pick a colour');
    const ask = await reads.show(ref as string);
    expect(ask.id).toBe(ref);
    expect(ask.title).toBe('Pick a colour');
    expect(ask.why).toBe('Ready');
  });

  test('an input ask carries the fixed sentences and none of the words it was raised with', async () => {
    const { store, reads } = world();
    const ref = await pasteCard(store);
    const ask = await reads.show(ref as string);
    expect(ask.type).toBe('input');
    expect(ask.title).toBe(INPUT_LIST_SUBJECT);
    expect(ask.why).toBe(INPUT_LIST_WHY);
    const text = JSON.stringify(ask);
    for (const leaked of ['PROD_DB_PASSWORD', 'sealed:vercel', '/home/owner/.env', 'paste it'])
      expect(text).not.toContain(leaked);
    expect(ask).not.toHaveProperty('context');
    expect(ask).not.toHaveProperty('recommendation');
    expect(ask).not.toHaveProperty('options');
  });

  test('a value that is not secret is called what it is, by the one title the machine writes; its other words stay covered', async () => {
    const { store, reads } = world();
    const ref = await store
      .view('daemon')
      .raise({ kind: 'input', title: PLAIN_INPUT_SUBJECT, why: SECRET_WORDS, raisedBy: 'daemon' }, key());
    // A title that only looks like it is no such title.
    const near = await store
      .view('daemon')
      .raise({ kind: 'input', title: `${PLAIN_INPUT_SUBJECT} now`, why: SECRET_WORDS, raisedBy: 'daemon' }, key());
    const page = await reads.find({});
    const titles = new Map(page.rows.map(row => [row.id as string, [row.title, row.summary]]));
    expect(titles.get(ref as string)).toEqual([PLAIN_INPUT_SUBJECT, INPUT_LIST_WHY]);
    expect(titles.get(near as string)).toEqual([INPUT_LIST_SUBJECT, INPUT_LIST_WHY]);
    const ask = await reads.show(ref as string);
    expect([ask.title, ask.why]).toEqual([PLAIN_INPUT_SUBJECT, INPUT_LIST_WHY]);
    expect(JSON.stringify([page, ask])).not.toContain('PROD_DB_PASSWORD');
  });

  test('an ask that does not exist, and an id that is not one, are both not found', async () => {
    const { reads } = world();
    await expect(reads.show('A999')).rejects.toBeInstanceOf(AskNotFoundError);
    await expect(reads.show('not an id')).rejects.toBeInstanceOf(AskNotFoundError);
    await expect(reads.show('not an id')).rejects.toThrow('no ask not an id');
  });
});

describe('child', () => {
  test('hands an ordinary ask’s child page to the port with the query as given', async () => {
    const { store, reads } = world();
    const ref = await ordinary(store, 'Pick a colour');
    for (const which of ['tabs', 'messages', 'versions'] as const) {
      const page = await reads.child(ref as string, which, { limit: 5 });
      expect(page.v).toBe(1);
      expect(Array.isArray(page.rows)).toBe(true);
    }
  });

  test('an input ask has no child to show: an empty page, and no cursor', async () => {
    const { store, reads } = world();
    const ref = await pasteCard(store);
    for (const which of ['tabs', 'messages', 'versions'] as const) {
      const page = await reads.child(ref as string, which, { limit: 50, cursor: 'whatever' });
      expect(page.rows).toEqual([]);
      expect(page.next).toBeNull();
    }
  });

  test('a child of an ask that is not there is not found', async () => {
    const { reads } = world();
    await expect(reads.child('A999', 'tabs', {})).rejects.toBeInstanceOf(AskNotFoundError);
  });
});
