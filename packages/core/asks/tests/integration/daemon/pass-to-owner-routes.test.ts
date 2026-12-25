import { afterAll, describe, expect, test } from 'bun:test';
import type { AgendaFerretsContext } from '../../../contract/index.ts';
import { AgendaSnapshotSchema } from '../../../contract/index.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

/**
 * FERRETRY'S OWN ITEM, ANSWERED THROUGH THE ROUTE THE APP CALLS (`POST /v1/ferrets/:ferretId/agenda`), every press the app offers on it. The item
 * is ABOUT the ferret and asks in words, so the app draws it on the ferret's own list with a box; whatever is pressed ends well for the ferret:
 * the owner's words arrive, "Not needed" tells it so in one line, and a snooze brings the item back, so the ferret never waits for ever.
 * Made-up ferret: `tess` works by itself and has nobody above it.
 */
const ferrets: AgendaFerretsContext = {
  has: async id => id === 'tess',
  leadOf: async () => undefined,
  addressOf: async id => id,
  get: async id => ({ id, mode: 'auto', birth: 'person', live: true, updatedAt: '1' }) as never,
  all: async () => ['tess'],
};
const halves: Awaited<ReturnType<typeof asksHalf>>[] = [];
afterAll(async () => {
  for (const half of halves) await half.close();
});

async function raised() {
  const half = await asksHalf({ 'agenda.context:ferrets': ferrets });
  halves.push(half);
  const view = half.asksV2For('vault');
  const passed = await view.passToOwner?.('tess', 'May I delete the old build?');
  if (passed === undefined) throw new Error('the Vault view must pass a question on');
  const shown = await half.asksV2For('agenda').show(passed.ref);
  const id = passed.ref.replace('^', '');
  const press = async (body: Record<string, unknown>) =>
    await half.call('POST /v1/ferrets/:ferretId/agenda', { ferretId: 'tess' }, { id, ...body });
  const typed = async (): Promise<string[]> => {
    const { Database } = await import('bun:sqlite');
    const db = new Database(half.databasePath(), { readonly: true });
    try {
      return (db.query("SELECT payload FROM outbox WHERE kind = 'deliver'").all() as { payload: string }[])
        .map(row => JSON.parse(row.payload) as { ferret: string; text: string })
        .filter(row => row.ferret === 'tess')
        .map(row => row.text);
    } finally {
      db.close();
    }
  };
  return { half, id, version: shown?.version, press, typed };
}

describe('the item is on the ferret’s own list, with a box to write in', () => {
  test('the list of the ferret holds it as a reply about tess, so the app draws words and a Send button', async () => {
    const r = await raised();
    const board = AgendaSnapshotSchema.parse(
      (await r.half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: 'tess' })).json(),
    );
    // the board of tess is where it stands (it is about her), as a reply: words in, a Send button; no options, no form
    const item = board.items.find(each => each.id === r.id);
    expect(item).toMatchObject({ kind: 'reply', ask: { kind: 'open-question' }, raisedBy: 'daemon' });
    expect(item?.subject).toBe('tess works by itself and needs you');
    expect(item?.why).toBe('tess asks:\n> May I delete the old build?');
  });
});

describe('the owner finds it where he looks: the app’s list, the ferret’s own page and fy ask', () => {
  test('both read it from the ferret’s own board (the one route the app and fy ask list from), and fy ask shows it by its id', async () => {
    const r = await raised();
    // the app's "waiting on you" list and `fy ask list` both read each ferret's board; `fy ask show` and the item page read the one item
    const board = AgendaSnapshotSchema.parse(
      (await r.half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: 'tess' })).json(),
    );
    expect(board.items.map(each => each.id)).toEqual([r.id]);
    const one = await r.half.call('GET /v1/ferrets/:ferretId/agenda/:id', { ferretId: 'tess', id: r.id });
    expect(one.status).toBe(200);
    expect(one.body).toContain('May I delete the old build?');
  });

  test('another ferret’s board does not hold it: it is about tess and nobody else', async () => {
    const r = await raised();
    const other = await r.half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: 'bo' });
    expect(other.status === 404 || AgendaSnapshotSchema.parse(other.json()).items.length === 0).toBe(true);
  });
});

describe('every press the app offers ends well for the ferret', () => {
  test('SEND (his words): the words are typed into tess, once', async () => {
    const r = await raised();
    const out = await r.press({
      action: 'resolve',
      response: { kind: 'open-question', answer: 'Yes, delete it.' },
      askVersion: r.version,
    });
    expect(out.status).toBe(200);
    const texts = await r.typed();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('The owner answered');
    expect(texts[0]).toContain('Yes, delete it.');
  });

  test('NOT NEEDED (no words): tess is told in one line that no answer is needed, and the item is closed', async () => {
    const r = await raised();
    const out = await r.press({ action: 'dismiss', askVersion: r.version });
    expect(out.status).toBe(200);
    const texts = await r.typed();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('dismissed');
    expect(texts[0]).toContain('no answer is needed');
    expect(texts[0]?.split('\n')).toHaveLength(1);
  });

  test('NOT NEEDED with a note: the note goes to tess too', async () => {
    const r = await raised();
    expect((await r.press({ action: 'dismiss', note: 'Do not bother with it.', askVersion: r.version })).status).toBe(
      200,
    );
    const texts = await r.typed();
    expect(texts[0]).toContain('no answer is needed');
    expect(texts[0]).toContain('Do not bother with it.');
  });

  test('DONE (the answer with no words): tess reads that the owner answered, never silence', async () => {
    const r = await raised();
    expect((await r.press({ action: 'resolve', askVersion: r.version })).status).toBe(200);
    const texts = await r.typed();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('The owner answered');
  });

  test('LATER (snooze): nothing is typed and the item comes back, so it is never lost', async () => {
    const r = await raised();
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect((await r.press({ action: 'snooze', until })).status).toBe(200);
    expect(await r.typed()).toEqual([]);
    expect((await r.press({ action: 'unsnooze' })).status).toBe(200);
    const shown = await r.half.asksV2For('agenda').show(r.id as never);
    expect(shown).toMatchObject({ state: 'open', waiting: 'owner' });
  });
});
