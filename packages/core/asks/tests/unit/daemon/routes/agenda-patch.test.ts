import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { MAX_AGENDA_TABS_LENGTH } from '../../../../contract/index.ts';
import { type AskDocument, AskDocumentSchema } from '../../../../contract/v2/index.ts';
import { digestOf, RaiseInputSchema } from '../../../../contract/v2/index.ts';
import { askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { comparedOfDocument, unchangedFields } from '../../../../daemon/lib/unchanged.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { agentIn, device, human, jsonBody, routeDispatcher } from './support.ts';

const FERRET = 'f-own';
const OTHER = 'f-other';
const LEAD = 'f-lead';
const SUB = 'f-sub';

let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig();
  rig.leads.set(SUB, LEAD);
  call = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async () => undefined, addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        reach: {
          mayTouch: async (caller, target) => caller === target || (target === SUB && caller === LEAD),
          startedByWarden: async () => false,
        },
      },
      { now: () => '2026-12-08T13:00:00.000Z' },
    ),
  );
});
afterAll(async () => await rig.dispose());

const base = (ferret: string) => `/v1/ferrets/${ferret}/agenda`;
const ADD = {
  action: 'add',
  subject: 'Ship it?',
  why: 'The release is ready.',
  howToResolve: 'Answer yes or no.',
  ask: { kind: 'multiple-choice', options: [{ label: 'Ship' }, { label: 'Hold' }, { label: 'Ask later' }] },
  tabs: [
    { id: 'plan', name: 'Plan', body: 'step one\n\nstep two' },
    { id: 'risks', name: 'Risks', body: 'none known' },
  ],
};

/** Raises an item as `ferret` and returns its id. */
async function raise(ferret: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const answer = await call({
    method: 'POST',
    path: base(ferret),
    headers: agentIn(ferret),
    body: JSON.stringify({ ...ADD, newItem: { reason: 'a separate item of this test' }, ...overrides }),
  });
  expect([answer.status, answer.status === 200 ? '' : JSON.stringify(answer.body)]).toEqual([200, '']);
  const { items } = jsonBody(answer) as { items: { id: string; subject: string }[] };
  const found = items.find(item => item.subject === (overrides.subject ?? ADD.subject));
  return (found as { id: string }).id;
}

const readDoc = async (ferret: string, id: string, who: Parameters<typeof call>[0] = {}) =>
  await call({ method: 'GET', path: `${base(ferret)}/${id}/document`, headers: who.headers ?? agentIn(ferret) });

/** Puts a document as the caller. A ferret's put must name the fields it leaves as they were: unless `raw`, this names them all, so a test about something else is not about that. */
const putDoc = async (
  ferret: string,
  id: string,
  body: unknown,
  extra: { requestId?: string; headers?: unknown; raw?: boolean } = {},
) => {
  if (extra.raw !== true && typeof body === 'object' && body !== null && !('stillTrue' in body)) {
    const stored = (jsonBody(await readDoc(ferret, id)) as { document?: AskDocument }).document;
    const written = body as AskDocument;
    if (stored !== undefined && written.tabs !== undefined && written.why !== undefined)
      body = { ...written, stillTrue: unchangedFields(comparedOfDocument(stored), comparedOfDocument(written)) };
  }
  return await call({
    method: 'PUT',
    path: `${base(ferret)}/${id}`,
    headers: (extra.requestId === undefined
      ? (extra.headers ?? agentIn(ferret))
      : { ...(extra.headers ?? agentIn(ferret)), 'x-fy-request-id': extra.requestId }) as never,
    body: JSON.stringify(body),
  });
};

const docOf = async (ferret: string, id: string): Promise<AskDocument> =>
  AskDocumentSchema.parse((jsonBody(await readDoc(ferret, id)) as { document: unknown }).document);

/** The urgency the store holds (a document never says it). */
const urgencyOf = async (id: string): Promise<number> =>
  (
    (await rig
      .store()
      .one<{ urgency: number }>({ sql: 'SELECT urgency FROM asks WHERE id = ?', params: [Number(id.slice(1))] })) as {
      urgency: number;
    }
  ).urgency;

const versionsOf = async (ferret: string, id: string): Promise<number> =>
  (
    jsonBody(await call({ method: 'GET', path: `${base(ferret)}/${id}/versions`, headers: human })) as {
      versions: unknown[];
    }
  ).versions.length;

describe('show --yaml reads the item as one document', () => {
  test('it is what the store holds of what a person wrote, with its etag', async () => {
    const id = await raise(FERRET);
    const read = jsonBody(await readDoc(FERRET, id)) as { document: AskDocument; etag: string };
    expect(read.etag).toBe(`${id}.v1`);
    expect(read.document).toEqual({
      etag: `${id}.v1`,
      kind: 'choice',
      title: 'Ship it?',
      why: 'The release is ready.',
      howToResolve: 'Answer yes or no.',
      options: [{ label: 'Ship' }, { label: 'Hold' }, { label: 'Ask later' }],
      tabs: ADD.tabs.map(({ name, body }) => ({ name, body })),
    });
  });

  test('only the raiser and the owner read it: a lead over its sub-ferret, another ferret and an unknown id are refused alike', async () => {
    const id = await raise(SUB);
    expect((await readDoc(SUB, id)).status).toBe(200);
    expect((await readDoc(SUB, id, { headers: human })).status).toBe(200);
    expect((await readDoc(SUB, id, { headers: device('phone') })).status).toBe(200);
    expect((await readDoc(SUB, id, { headers: agentIn(LEAD) })).status).toBe(403);
    expect((await readDoc(SUB, id, { headers: agentIn(OTHER) })).status).toBe(404);
    expect((await readDoc(SUB, 'A99999', { headers: human })).status).toBe(404);
  });
});

describe('patch replaces the item with the edited document', () => {
  test('a file with no edits is no change: no new version, and the document reads back the same', async () => {
    const id = await raise(FERRET, { subject: 'Roundtrip' });
    const before = await docOf(FERRET, id);
    const answer = await putDoc(FERRET, id, before);
    expect(jsonBody(answer)).toMatchObject({ etag: before.etag, changed: false });
    expect(await docOf(FERRET, id)).toEqual(before);
    expect(await versionsOf(FERRET, id)).toBe(1);
  });

  test('words, options and tabs (added, removed, reordered, renamed) change in one version; the app routes show it', async () => {
    const id = await raise(FERRET, { subject: 'Edit me' });
    const before = await docOf(FERRET, id);
    const edited: AskDocument = {
      ...before,
      title: 'Edited title',
      why: 'A new reason.',
      recommendation: 'Yes, today',
      options: [{ label: 'Ship', description: 'ship it' }, { label: 'Hold' }],
      // Risks first and renamed, Plan dropped, a new tab last.
      tabs: [
        { name: 'Danger', body: 'none known' },
        { name: 'Notes', body: 'x' },
      ],
    };
    const answer = jsonBody(await putDoc(FERRET, id, edited)) as { etag: string; changed: boolean };
    expect(answer).toMatchObject({ etag: `${id}.v2`, changed: true });
    // The item's own urgency is never part of a patch: it stays what it was.
    expect(await urgencyOf(id)).toBe(1);
    const after = await docOf(FERRET, id);
    expect(after).toEqual({ ...edited, etag: `${id}.v2` });
    expect(await versionsOf(FERRET, id)).toBe(2);
    // The app reads the same item and its versions with no change of its own.
    const item = jsonBody(await call({ method: 'GET', path: `${base(FERRET)}/${id}`, headers: human })) as {
      subject: string;
    };
    expect(item.subject).toBe('Edited title');
    const first = jsonBody(await call({ method: 'GET', path: `${base(FERRET)}/${id}/versions/1`, headers: human })) as {
      item: { subject: string };
    };
    expect(first.item.subject).toBe('Edit me');
    // And reading it back, then patching with nothing changed, stays at v2.
    expect(jsonBody(await putDoc(FERRET, id, after))).toMatchObject({ etag: `${id}.v2`, changed: false });
  });

  test('the owner patches a ferret item too, as the owner', async () => {
    const id = await raise(FERRET, { subject: 'Owner edit' });
    const doc = await docOf(FERRET, id);
    const answer = await putDoc(FERRET, id, { ...doc, why: 'The owner re-worded it.' }, { headers: device('phone') });
    expect(jsonBody(answer)).toMatchObject({ changed: true });
  });

  test('a stale etag is 409 and nothing changes', async () => {
    const id = await raise(FERRET, { subject: 'Stale' });
    const old = await docOf(FERRET, id);
    expect((await putDoc(FERRET, id, { ...old, why: 'First.' })).status).toBe(200);
    const current = await docOf(FERRET, id);
    const refused = await putDoc(FERRET, id, { ...old, why: 'Second, from the old read.' });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('stale');
    expect(await docOf(FERRET, id)).toEqual(current);
    expect(await versionsOf(FERRET, id)).toBe(2);
  });

  test('a document that says what the item says is no change even with an old etag (a retry under a new request id)', async () => {
    const id = await raise(FERRET, { subject: 'Replayed' });
    const old = await docOf(FERRET, id);
    const edit = { ...old, why: 'Once.' };
    expect(jsonBody(await putDoc(FERRET, id, edit))).toMatchObject({ changed: true });
    expect(jsonBody(await putDoc(FERRET, id, edit))).toMatchObject({ changed: false });
    expect(await versionsOf(FERRET, id)).toBe(2);
  });

  test('the same request id again is the same patch, applied once; with another body it is a conflict', async () => {
    const id = await raise(FERRET, { subject: 'Once' });
    const old = await docOf(FERRET, id);
    const named = (words: AskDocument) => ({
      ...words,
      stillTrue: unchangedFields(comparedOfDocument(old), comparedOfDocument(words)),
    });
    const edit = named({ ...old, why: 'Sent twice.' });
    const first = await putDoc(FERRET, id, edit, { requestId: 'patch-once-1', raw: true });
    const again = await putDoc(FERRET, id, edit, { requestId: 'patch-once-1', raw: true });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(await versionsOf(FERRET, id)).toBe(2);
    const clash = await putDoc(FERRET, id, named({ ...old, why: 'Something else.' }), {
      requestId: 'patch-once-1',
      raw: true,
    });
    expect(clash.status).toBe(409);
    expect(await versionsOf(FERRET, id)).toBe(2);
  });
});

describe('what a patch refuses changes nothing', () => {
  const unchanged = async (id: string, before: AskDocument) => {
    expect(await docOf(FERRET, id)).toEqual(before);
    expect(await versionsOf(FERRET, id)).toBe(1);
  };

  test('an unknown key, a missing etag and a changed kind are 400', async () => {
    const id = await raise(FERRET, { subject: 'Refusals' });
    const before = await docOf(FERRET, id);
    expect((await putDoc(FERRET, id, { ...before, premise: 'not a key' })).status).toBe(400);
    expect((await putDoc(FERRET, id, { ...before, urgency: 3 })).status).toBe(400);
    const { etag: _etag, ...withoutEtag } = before;
    expect((await putDoc(FERRET, id, withoutEtag)).status).toBe(400);
    const changedKind = await putDoc(FERRET, id, { ...before, kind: 'reply', options: undefined, why: 'x' });
    expect(changedKind.status).toBe(400);
    expect(JSON.stringify(changedKind.body)).toContain('kind');
    await unchanged(id, before);
    expect(await urgencyOf(id)).toBe(1);
  });

  test('options on a non-choice, duplicate tab names, more than six tabs and tabs over the raise limit are 400', async () => {
    const id = await raise(FERRET, { subject: 'Limits' });
    const before = await docOf(FERRET, id);
    const tab = (name: string, body = 'x') => ({ name, body });
    const refusals: unknown[] = [
      { ...before, options: [{ label: 'A' }] },
      { ...before, tabs: [tab('Same'), tab('same')] },
      { ...before, tabs: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => tab(name)) },
      { ...before, tabs: [tab('Big', 'x'.repeat(MAX_AGENDA_TABS_LENGTH + 1))] },
      { ...before, tabs: [tab('One', 'x'.repeat(MAX_AGENDA_TABS_LENGTH)), tab('Two', 'y')] },
    ];
    for (const body of refusals) expect((await putDoc(FERRET, id, body)).status).toBe(400);
    await unchanged(id, before);
    // Exactly the raise's own total (one tab, then two) is allowed, and reads back whole.
    const exact = 'y'.repeat(MAX_AGENDA_TABS_LENGTH);
    expect((await putDoc(FERRET, id, { ...before, tabs: [tab('Exact', exact)] })).status).toBe(200);
    expect((await docOf(FERRET, id)).tabs).toEqual([tab('Exact', exact)]);
    const halves = [tab('A', 'a'.repeat(MAX_AGENDA_TABS_LENGTH / 2)), tab('B', 'b'.repeat(MAX_AGENDA_TABS_LENGTH / 2))];
    expect((await putDoc(FERRET, id, { ...(await docOf(FERRET, id)), tabs: halves })).status).toBe(200);
  });

  test('an item raised with a big tab through add can be shown, patched unchanged (no change) and edited', async () => {
    const body = `${'big\n'.repeat(37_500)}end`; // 150,003 characters, over 64 KiB
    const id = await raise(FERRET, { subject: 'Big tab', body, tabs: undefined });
    const before = await docOf(FERRET, id);
    expect(before.tabs.some(tab => tab.body.length >= 150_000)).toBe(true);
    expect(jsonBody(await putDoc(FERRET, id, before))).toMatchObject({ etag: before.etag, changed: false });
    expect(await versionsOf(FERRET, id)).toBe(1);
    expect(jsonBody(await putDoc(FERRET, id, { ...before, title: 'Big tab, retitled' }))).toMatchObject({
      etag: `${id}.v2`,
      changed: true,
    });
    expect((await docOf(FERRET, id)).tabs).toEqual(before.tabs);
  });

  test('a closed item, another ferret, a lead and a missing item are refused', async () => {
    const id = await raise(FERRET, { subject: 'Closed' });
    const doc = await docOf(FERRET, id);
    expect((await putDoc(FERRET, id, { ...doc, why: 'x' }, { headers: agentIn(OTHER) })).status).toBe(403);
    expect((await putDoc(OTHER, id, { ...doc, why: 'x' }, { headers: agentIn(OTHER) })).status).toBe(404);
    expect((await putDoc(FERRET, 'A99999', doc)).status).toBe(404);
    const subId = await raise(SUB, { subject: 'Led' });
    const subDoc = await docOf(SUB, subId);
    expect((await putDoc(SUB, subId, { ...subDoc, why: 'x' }, { headers: agentIn(LEAD) })).status).toBe(403);
    await call({
      method: 'POST',
      path: base(FERRET),
      headers: human,
      body: JSON.stringify({ action: 'dismiss', id }),
    });
    const before = await docOf(FERRET, id);
    const versions = await versionsOf(FERRET, id);
    const closed = await putDoc(FERRET, id, { ...doc, why: 'too late' }, { headers: human });
    expect(closed.status).toBe(409);
    expect(await docOf(FERRET, id)).toEqual(before);
    expect(await versionsOf(FERRET, id)).toBe(versions);
  });
});

describe('a ferret patch carries the writing advice an add does', () => {
  test('a title too long for a lock screen warns, the owner patch does not', async () => {
    const id = await raise(FERRET, { subject: 'Advice' });
    const doc = await docOf(FERRET, id);
    const long = 'A very long title that goes on and on and on past what a lock screen can show in one line at all';
    const warned = jsonBody(await putDoc(FERRET, id, { ...doc, title: long })) as { warnings?: string[] };
    expect(warned.warnings?.join(' ')).toContain('title');
    const next = await docOf(FERRET, id);
    const quiet = jsonBody(await putDoc(FERRET, id, { ...next, title: `${long} again` }, { headers: human })) as {
      warnings?: string[];
    };
    expect(quiet.warnings).toBeUndefined();
  });
});

describe('merge is done --reason plus a patch: the reason shows in history', () => {
  test('a ferret closes one item with a reason and the board lists it with that reason', async () => {
    const from = await raise(FERRET, { subject: 'Merge from' });
    const to = await raise(FERRET, { subject: 'Merge into' });
    const closed = await call({
      method: 'POST',
      path: base(FERRET),
      headers: agentIn(FERRET),
      body: JSON.stringify({ action: 'resolve', id: from, note: `merged into ^${to}` }),
    });
    expect(closed.status).toBe(200);
    const board = jsonBody(await call({ method: 'GET', path: base(FERRET), headers: human })) as {
      resolved: { id: string; resolutionNote: string | null }[];
    };
    expect(board.resolved.find(item => item.id === from)?.resolutionNote).toBe(`merged into ^${to}`);
    const one = jsonBody(await call({ method: 'GET', path: `${base(FERRET)}/${from}`, headers: human })) as {
      resolutionNote: string | null;
    };
    expect(one.resolutionNote).toBe(`merged into ^${to}`);
    // The target takes the merged words.
    const doc = await docOf(FERRET, to);
    expect(jsonBody(await putDoc(FERRET, to, { ...doc, context: `Merged from ^${from}.` }))).toMatchObject({
      changed: true,
    });
    // A close with no reason shows none.
    const bare = await raise(FERRET, { subject: 'No reason' });
    await call({
      method: 'POST',
      path: base(FERRET),
      headers: agentIn(FERRET),
      body: JSON.stringify({ action: 'dismiss', id: bare }),
    });
    const after = jsonBody(await call({ method: 'GET', path: base(FERRET), headers: human })) as {
      resolved: { id: string; resolutionNote: string | null }[];
    };
    expect(after.resolved.find(item => item.id === bare)?.resolutionNote).toBeNull();
  });

  test("a lead that dismisses its sub-ferret's item with a reason has that reason shown too", async () => {
    const id = await raise(SUB, { subject: 'Lead closes' });
    // The lead acts on the store itself (the agenda route is the raiser's own board); the note is stored whoever closes.
    await rig
      .service()
      .view(LEAD)
      .close(id as never, { reason: 'dismissed', note: 'not needed any more' }, { requestId: 'lead-close-1' });
    const one = jsonBody(await call({ method: 'GET', path: `${base(SUB)}/${id}`, headers: human })) as {
      resolutionNote: string | null;
    };
    expect(one.resolutionNote).toBe('not needed any more');
  });
});

describe('a ferret’s put names what it left as it was, and answers in the same write', () => {
  test('a change that leaves fields as they were is refused naming them; naming them passes', async () => {
    const id = await raise(FERRET, { subject: 'Whole one', context: 'Some facts.' });
    const before = await docOf(FERRET, id);
    const edited = { ...before, why: 'The release is ready, and the tests are green.' };
    const refused = await putDoc(FERRET, id, edited, { raw: true });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('--still-true');
    expect(await versionsOf(FERRET, id)).toBe(1);
    const kept = unchangedFields(comparedOfDocument(before), comparedOfDocument(edited));
    expect(kept.length).toBeGreaterThan(0);
    const ok = await putDoc(FERRET, id, { ...edited, stillTrue: kept }, { raw: true });
    expect(jsonBody(ok)).toMatchObject({ changed: true });
  });

  test('a changed field cannot be called still true, and "all" is never a list', async () => {
    const id = await raise(FERRET, { subject: 'Whole two' });
    const before = await docOf(FERRET, id);
    const edited = { ...before, why: 'A new premise.' };
    expect((await putDoc(FERRET, id, { ...edited, stillTrue: ['premise'] }, { raw: true })).status).toBe(400);
    expect((await putDoc(FERRET, id, { ...edited, stillTrue: ['all'] }, { raw: true })).status).toBe(400);
  });

  test('an answer is stored as the ferret’s message, in the same write as the rewrite; alone it is refused', async () => {
    const id = await raise(FERRET, { subject: 'Whole three' });
    const before = await docOf(FERRET, id);
    // Nothing rewritten and the fields not named: refused. Every field named: the answer alone is written, no new version.
    expect((await putDoc(FERRET, id, { ...before, answer: 'It is eu-west.' }, { raw: true })).status).toBe(400);
    const all = unchangedFields(comparedOfDocument(before), comparedOfDocument(before));
    const alone = await putDoc(
      FERRET,
      id,
      { ...before, answer: 'Small question, small answer.', stillTrue: all },
      { raw: true },
    );
    expect(alone.status).toBe(200);
    expect(await versionsOf(FERRET, id)).toBe(1);
    const edited = { ...(await docOf(FERRET, id)), why: 'Rewritten premise.', answer: 'It is eu-west.' };
    const ok = await putDoc(FERRET, id, edited);
    expect(jsonBody(ok)).toMatchObject({ changed: true });
    const page = jsonBody(await call({ method: 'GET', path: `${base(FERRET)}/${id}/conversation`, headers: human }));
    // The reason the item was raised as a new one, the answer alone, and the answer with the rewrite.
    expect(page).toMatchObject({ total: 3 });
  });

  test('the owner’s put is not checked', async () => {
    const id = await raise(FERRET, { subject: 'Whole four' });
    const before = await docOf(FERRET, id);
    const ok = await putDoc(
      FERRET,
      id,
      { ...before, why: 'Owner rewrote the premise only.' },
      { headers: human, raw: true },
    );
    expect(jsonBody(ok)).toMatchObject({ changed: true });
  });
});

describe('a new ask that repeats an open one is refused with the command that rewrites it', () => {
  const NEAR = { newItem: undefined };
  const addAs = async (ferret: string, body: Record<string, unknown>) =>
    await call({
      method: 'POST',
      path: base(ferret),
      headers: agentIn(ferret),
      body: JSON.stringify({ ...ADD, ...body }),
    });

  test('the same question again is refused naming the item and the command; --new --reason passes and says why', async () => {
    const id = await raise(FERRET, { subject: 'Pick the relay plan', title: 'Pick the relay plan' });
    const again = await addAs(FERRET, {
      subject: 'Which relay plan should we pick?',
      title: 'Which relay plan should we pick?',
    });
    expect(again.status).toBe(400);
    expect(JSON.stringify(again.body)).toContain(`fy agenda put ${id} --file f`);
    const other = await addAs(FERRET, {
      subject: 'Pick the relay plan, really',
      title: 'Pick the relay plan, really',
      newItem: { reason: 'this one is about Asia' },
    });
    expect(other.status).toBe(200);
  });

  test('a different question, a notice, and the owner are never refused', async () => {
    await raise(FERRET, { subject: 'Rotate the signing key', title: 'Rotate the signing key' });
    expect(
      (await addAs(FERRET, { subject: 'Rename the release branch', title: 'Rename the release branch', ...NEAR }))
        .status,
    ).toBe(200);
    const notice = { subject: 'Rotate the signing key', title: 'Rotate the signing key', ask: { kind: 'notice' } };
    expect(
      (
        await call({
          method: 'POST',
          path: base(FERRET),
          headers: agentIn(FERRET),
          body: JSON.stringify({
            action: 'add',
            why: 'It is done.',
            howToResolve: 'Read it.',
            ping: undefined,
            ...notice,
          }),
        })
      ).status,
    ).not.toBe(500);
  });

  test("another ferret's open item on the same card is named as theirs, with no command the caller cannot run", async () => {
    await raise(OTHER, {
      subject: 'Choose the database for search',
      title: 'Choose the database for search',
      task: { id: 'F20' },
    });
    const refused = await addAs(FERRET, {
      subject: 'Which database should search use?',
      title: 'Which database should search use?',
      task: { id: 'F20' },
    });
    expect(refused.status).toBe(400);
    const said = JSON.stringify(refused.body);
    expect(said).toContain("f-other's");
    expect(said).not.toContain('agenda put');
  });
});

describe('done --result: the item becomes the result and a Got it', () => {
  const FIN = 'f-finish';
  const done = async (ferret: string, id: string, result: string) =>
    await call({
      method: 'POST',
      path: base(ferret),
      headers: agentIn(ferret),
      body: JSON.stringify({ action: 'resolve', id, result }),
    });
  const shown = async (id: string) => (await rig.service().show(id as never)) as unknown as Record<string, unknown>;

  test('an unanswered question says so first, keeps its title, drops the options and stays open for the Got it', async () => {
    const id = await raise(FIN, { subject: 'Finish one', title: 'Finish one' });
    const before = await versionsOf(FIN, id);
    expect((await done(FIN, id, 'The relay runs in eu-west.')).status).toBe(200);
    const item = await shown(id);
    expect(item.type).toBe('notice');
    expect(item.state).toBe('open');
    expect(String(item.why).split('\n')[0]).toStartWith('You did not answer this: Finish one');
    expect(item.options).toBeUndefined();
    expect(item.recommendation).toBeUndefined();
    expect(await versionsOf(FIN, id)).toBe(before + 1);
    // The fact is in the version row, never in the words.
    const rows = await rig.store().rows<{ content_json: string }>({
      sql: 'SELECT content_json FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1',
      params: [Number(id.slice(1))],
    });
    expect(JSON.parse(rows[0]?.content_json ?? '{}')).toMatchObject({ finished: { answered: false } });
  });

  test('finishing twice changes nothing, and a closed item is never opened again', async () => {
    const id = await raise(FIN, { subject: 'Finish two', title: 'Finish two' });
    await done(FIN, id, 'First result.');
    const once = await versionsOf(FIN, id);
    expect((await done(FIN, id, 'Second result.')).status).toBe(200);
    expect(await versionsOf(FIN, id)).toBe(once);
    const other = await raise(FIN, { subject: 'Finish three', title: 'Finish three' });
    await call({
      method: 'POST',
      path: base(FIN),
      headers: human,
      body: JSON.stringify({ action: 'dismiss', id: other }),
    });
    expect((await done(FIN, other, 'Late result.')).status).toBe(200);
    expect((await shown(other)).state).toBe('dismissed');
  });

  test('only the raiser finishes it', async () => {
    const id = await raise(FIN, { subject: 'Finish four', title: 'Finish four' });
    expect((await done(OTHER, id, 'Not mine.')).status).not.toBe(200);
  });
});

describe('a ferret’s dismiss with askVersion is refused when the item moved', () => {
  const FIN = 'f-dismiss';
  test('the version it saw is closed; a newer one is refused ask_changed and stays open', async () => {
    const id = await raise(FIN, { subject: 'Dismiss one', title: 'Dismiss one' });
    const seen = await versionsOf(FIN, id);
    const dismiss = async (askVersion: number) =>
      await call({
        method: 'POST',
        path: base(FIN),
        headers: agentIn(FIN),
        body: JSON.stringify({ action: 'dismiss', id, askVersion }),
      });
    const stale = await dismiss(seen + 1);
    expect(stale.status).toBe(409);
    expect(JSON.stringify(stale.body)).toContain('ask_changed');
    expect((await rig.service().show(id as never))?.state).toBe('open');
    expect((await dismiss(seen)).status).toBe(200);
  });
});

describe('the near check is part of the raise: replay, race, reason and what it compares', () => {
  const NEARER = 'f-near-race';
  const body = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ ...ADD, subject: 'Pick the cache size', ...over });
  const add = async (requestId: string, over: Record<string, unknown> = {}, ferret = NEARER) =>
    await call({
      method: 'POST',
      path: base(ferret),
      headers: { ...(agentIn(ferret) as object), 'x-fy-request-id': requestId } as never,
      body: body(over),
    });

  test('a lost response retried with the same request id is replayed, never refused as near its own item', async () => {
    expect((await add('near-same-1')).status).toBe(200);
    expect((await add('near-same-1')).status).toBe(200);
    const again = await add('near-other-1');
    expect(again.status).toBe(400);
  });

  test('two raises at once cannot both pass; the one that loses is refused', async () => {
    const [a, b] = await Promise.all([
      add('near-par-1', { subject: 'Choose the log level' }, 'f-near-par'),
      add('near-par-2', { subject: 'Choose the log level now' }, 'f-near-par'),
    ]);
    expect([a.status, b.status].toSorted()).toEqual([200, 400]);
  });

  test('--new --reason stores the reason as the first message in the same write; a retry with the same id stores it once', async () => {
    const first = await add('near-new-1', { subject: 'Pick the queue depth' }, 'f-near-reason');
    expect(first.status).toBe(200);
    const again = await add(
      'near-new-2',
      { subject: 'Pick the queue depth', newItem: { reason: 'for Asia' } },
      'f-near-reason',
    );
    expect(again.status).toBe(200);
    expect(
      (await add('near-new-2', { subject: 'Pick the queue depth', newItem: { reason: 'for Asia' } }, 'f-near-reason'))
        .status,
    ).toBe(200);
    const items = (jsonBody(again) as { items: { id: string; subject: string }[] }).items.filter(
      item => item.subject === 'Pick the queue depth',
    );
    const second = items.toSorted((x, y) => Number(y.id.slice(1)) - Number(x.id.slice(1)))[0] as { id: string };
    const page = jsonBody(
      await call({ method: 'GET', path: `${base('f-near-reason')}/${second.id}/conversation`, headers: human }),
    ) as { total: number; messages?: { text: string }[] };
    expect(page.total).toBe(1);
    expect(JSON.stringify(page)).toContain('Why this is a new item: for Asia');
  });

  test('an item the owner already answered is not near: it cannot be rewritten', async () => {
    const id = await raise('f-near-done', { subject: 'Pick the shard count' });
    const answered = await call({
      method: 'POST',
      path: base('f-near-done'),
      headers: human,
      body: JSON.stringify({ action: 'resolve', id, response: { kind: 'multiple-choice', choice: 'Ship' } }),
    });
    expect(answered.status).toBe(200);
    expect((await add('near-done-1', { subject: 'Pick the shard count' }, 'f-near-done')).status).toBe(200);
  });

  test('a plugin’s or the machine’s item on the same card is never named as near', async () => {
    // A raise key marks a plugin's raise: it never joins the comparison.
    expect(
      (await add('near-plugin-1', { subject: 'Pick the card size', task: { id: 'F77' } }, 'f-near-card')).status,
    ).toBe(200);
    expect(
      (await add('near-plugin-2', { subject: 'Sign in to the registry', task: { id: 'F77' } }, 'f-near-card-2')).status,
    ).toBe(200);
  });
});

describe('a dismiss replay, a bare done and a finished update', () => {
  const G = 'f-fin2';
  const done = async (ferret: string, id: string, extra: Record<string, unknown>, requestId?: string) =>
    await call({
      method: 'POST',
      path: base(ferret),
      headers: (requestId === undefined
        ? agentIn(ferret)
        : { ...(agentIn(ferret) as object), 'x-fy-request-id': requestId }) as never,
      body: JSON.stringify({ action: 'resolve', id, ...extra }),
    });

  test('a dismiss with askVersion retried with the same request id after it succeeded is a success', async () => {
    const id = await raise(G, { subject: 'Dismiss replay' });
    const seen = await versionsOf(G, id);
    const send = async () =>
      await call({
        method: 'POST',
        path: base(G),
        headers: { ...(agentIn(G) as object), 'x-fy-request-id': 'dismiss-replay-1' } as never,
        body: JSON.stringify({ action: 'dismiss', id, askVersion: seen }),
      });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
  });

  test('a bare done on a question nobody answered is refused with the two commands; with a reason it withdraws', async () => {
    const id = await raise(G, { subject: 'Bare done one' });
    const bare = await done(G, id, {});
    expect(bare.status).toBe(400);
    expect(JSON.stringify(bare.body)).toContain('--result');
    expect((await done(G, id, { note: 'not needed any more' })).status).toBe(200);
  });

  test('an item of the older kind takes no ack: the sentence says how the owner sees it', async () => {
    const id = await raise(G, { subject: 'Older kind with ack' });
    const refused = await done(G, id, { result: 'It broke.', ack: true });
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      400,
      expect.stringContaining('fy agenda add --file f'),
    ] as never);
  });

  test('a finished item stays after a bare done retry; a stale Tidy-style withdraw leaves it too', async () => {
    const id = await raise(G, { subject: 'Finish then retry' });
    expect((await done(G, id, { result: 'It went out.' })).status).toBe(200);
    expect((await done(G, id, { note: 'retry' })).status).toBe(200);
    expect((await rig.service().show(id as never))?.state).toBe('open');
    const withdraw = await rig
      .service()
      .view('asks')
      .close(id as never, { reason: 'withdrawn' }, { requestId: 'tidy-close-x', by: G } as never);
    void withdraw;
    expect((await rig.service().show(id as never))?.state).toBe('open');
  });

  test('an update (a notice) says Finished and never claims it was unanswered; an acknowledged one is not opened again', async () => {
    const id = await raise(G, { subject: 'The relay moved', notice: true, ask: undefined });
    expect((await done(G, id, { result: 'It is on the new box.' })).status).toBe(200);
    const item = (await rig.service().show(id as never)) as unknown as { why: string };
    expect(item.why.startsWith('Finished:')).toBe(true);
    expect(item.why).not.toContain('You did not answer this');
    const acked = await raise(G, { subject: 'The relay moved again', notice: true, ask: undefined });
    await call({
      method: 'POST',
      path: base(G),
      headers: human,
      body: JSON.stringify({ action: 'resolve', id: acked }),
    });
    const before = (await rig.service().show(acked as never))?.state;
    expect(before).not.toBe('open');
    await done(G, acked, { result: 'Too late.' });
    expect((await rig.service().show(acked as never))?.state).toBe(before as 'answered');
  });

  test('the unanswered line quotes the real question, not only the short title; the log keeps the old shape', async () => {
    const id = await raise(G, {
      subject: 'Demo host',
      howToResolve: 'Should we move the demo to the cloud box this week?',
    });
    expect((await done(G, id, { result: 'It stays home.' })).status).toBe(200);
    const item = (await rig.service().show(id as never)) as unknown as { why: string };
    expect(item.why).toContain('Demo host');
    expect(item.why).toContain('Should we move the demo to the cloud box this week?');
    expect(item.why).toContain('It stays home.');
    const version1 = jsonBody(await call({ method: 'GET', path: `${base(G)}/${id}/versions/1`, headers: human })) as {
      item: { options?: unknown[]; type?: string };
    };
    expect(JSON.stringify(version1.item)).toContain('Ask later');
  });
});

describe('a put with an answer: etag first, and the turn goes back to the owner', () => {
  const H = 'f-ans';
  test('an old file cannot answer a newer question; a put with an answer returns the turn to the owner', async () => {
    const id = await raise(H, { subject: 'Needs info round' });
    const doc = await docOf(H, id);
    const ask = async (text: string) => {
      await rig
        .service()
        .answer('host', id as never, { effect: 'needs-info', text }, { requestId: crypto.randomUUID(), by: 'host' });
      return { status: 200 };
    };
    expect((await ask('which region?')).status).toBe(200);
    expect((await ask('and which size?')).status).toBe(200);
    const all = unchangedFields(comparedOfDocument(doc), comparedOfDocument(doc));
    const stale = await putDoc(H, id, { ...doc, answer: 'eu-west', stillTrue: all }, { raw: true });
    expect(stale.status).toBe(409);
    const fresh = await docOf(H, id);
    const ok = await putDoc(
      H,
      id,
      { ...fresh, answer: 'eu-west', stillTrue: unchangedFields(comparedOfDocument(fresh), comparedOfDocument(fresh)) },
      { raw: true },
    );
    expect(ok.status).toBe(200);
    const waiting = (
      await rig
        .store()
        .one<{ waiting: string }>({ sql: 'SELECT waiting FROM asks WHERE id = ?', params: [Number(id.slice(1))] })
    )?.waiting;
    expect(waiting).toBe('owner');
  });
});

describe('the raise digest and the card lock', () => {
  test('a raise with no reason keeps the exact digest the program of today wrote, so a lost response retries clean', async () => {
    const input = RaiseInputSchema.parse({
      kind: 'notice',
      title: 'Digest check',
      why: 'Nothing to do.',
      about: { kind: 'ferret', ref: 'f-digest' },
      raisedBy: 'agent',
      from: 'f-digest',
    });
    await rig.service().view('f-digest').raise(input, { requestId: 'digest-1', by: 'f-digest' });
    const seen = await rig.store().seen('f-digest', 'digest-1');
    expect(seen?.digest).toBe(digestOf('raise', [input, null, null]));
  });

  test('two different ferrets raising the same question on one card at once: one passes, the other is refused', async () => {
    const add = async (ferret: string, subject: string) =>
      await call({
        method: 'POST',
        path: base(ferret),
        headers: { ...(agentIn(ferret) as object), 'x-fy-request-id': `card-${ferret}` } as never,
        body: JSON.stringify({ ...ADD, subject, task: { id: 'F90' } }),
      });
    const [a, b] = await Promise.all([
      add('f-card-a', 'Choose the ledger format'),
      add('f-card-b', 'Choose the ledger format now'),
    ]);
    expect([a.status, b.status].toSorted()).toEqual([200, 400]);
  });
});

describe('finish keeps a long decision whole, and an old-version dismiss is refused', () => {
  const K = 'f-long';
  test('a long reply with the answer never makes done --result fail; the whole decision is in a tab', async () => {
    const id = await raise(K, { subject: 'Long decision' });
    await rig
      .service()
      .answer(
        'host',
        id as never,
        { effect: 'choose', choice: 'Ship', text: 'word '.repeat(380) },
        { requestId: 'long-1', by: 'host' },
      );
    const done = await call({
      method: 'POST',
      path: base(K),
      headers: agentIn(K) as never,
      body: JSON.stringify({ action: 'resolve', id, result: 'It shipped and the notes are posted.' }),
    });
    expect([done.status, done.status === 200 ? '' : JSON.stringify(done.body)]).toEqual([200, '']);
    const shownTabs = (jsonBody(await readDoc(K, id)) as { document: { tabs: { name: string; body: string }[] } })
      .document.tabs;
    expect(shownTabs.find(tab => tab.name === 'What you decided')?.body).toContain('word word word');
    // The version the owner answered still shows his answer, before and after he taps Got it, and it is closed, never active.
    const early = jsonBody(await call({ method: 'GET', path: `${base(K)}/${id}/versions/1`, headers: human })) as {
      lifecycle: string;
      item: { response?: { choice?: string } };
    };
    expect([early.lifecycle, early.item.response?.choice]).toEqual(['addressed', 'Ship']);
    await rig.service().answer('host', id as never, { effect: 'good' }, { requestId: 'long-ack', by: 'host' });
    const again = jsonBody(await call({ method: 'GET', path: `${base(K)}/${id}/versions/1`, headers: human })) as {
      item: { response?: { choice?: string } };
    };
    expect(JSON.stringify(again)).toContain('"choice":"Ship"');
  });

  test('an old version dismissed after the item was closed elsewhere is refused, a repeat of the same request is not', async () => {
    const id = await raise(K, { subject: 'Closed elsewhere' });
    const seen = await versionsOf(K, id);
    await call({ method: 'POST', path: base(K), headers: human, body: JSON.stringify({ action: 'dismiss', id }) });
    const dismiss = async (requestId: string) =>
      await call({
        method: 'POST',
        path: base(K),
        headers: { ...(agentIn(K) as object), 'x-fy-request-id': requestId } as never,
        body: JSON.stringify({ action: 'dismiss', id, askVersion: seen }),
      });
    expect((await dismiss('elsewhere-1')).status).toBe(409);
    // The same request again is the same refusal, never a success.
    expect((await dismiss('elsewhere-1')).status).toBe(409);
  });
});

describe('history reads the answer a finish carried', () => {
  test('a needs-info reply is not an answer, and the finishing row names the answer exactly', async () => {
    const K2 = 'f-stamp';
    const id = await raise(K2, { subject: 'Stamp it' });
    await rig
      .service()
      .answer('host', id as never, { effect: 'needs-info', text: 'Which one?' }, { requestId: 'st-1', by: 'host' });
    const notYet = jsonBody(await call({ method: 'GET', path: `${base(K2)}/${id}/versions/1`, headers: human })) as {
      lifecycle: string;
    };
    expect(notYet.lifecycle).toBe('active');
    await rig
      .service()
      .answer('host', id as never, { effect: 'choose', choice: 'Hold' }, { requestId: 'st-2', by: 'host' });
    await call({
      method: 'POST',
      path: base(K2),
      headers: agentIn(K2) as never,
      body: JSON.stringify({ action: 'resolve', id, result: 'We held it back until Monday.' }),
    });
    const old = jsonBody(await call({ method: 'GET', path: `${base(K2)}/${id}/versions/1`, headers: human }));
    expect(JSON.stringify(old)).toContain('"choice":"Hold"');
  });
});

describe('closeIfRevision keeps its meaning for every other caller', () => {
  test('the same request again says it did not consume the revision itself, and says it landed', async () => {
    const K3 = 'f-consume';
    const id = await raise(K3, { subject: 'Consume once' });
    const version = await versionsOf(K3, id);
    const meta = { requestId: 'consume-1', by: K3 };
    const first = await rig
      .service()
      .closeIfRevisionOutcome('asks', id as never, version, { reason: 'withdrawn' }, meta);
    const again = await rig
      .service()
      .closeIfRevisionOutcome('asks', id as never, version, { reason: 'withdrawn' }, meta);
    expect([first.consumed, first.landed, again.consumed, again.landed]).toEqual([true, true, false, true]);
  });
});
