import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AgendaListSnapshotSchema, AgendaSnapshotSchema, formWords } from '../../../../contract/index.ts';
import type { AskDocument, OpenItems } from '../../../../contract/v2/index.ts';
import { actorId, askRoutes } from '../../../../daemon/lib/routes/ask-routes.ts';
import { NO_SUB_FERRETS } from '../../../../daemon/lib/sub-ferret/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { ZodError } from 'zod';
import {
  answerSendId,
  type AskKind,
  AskRefusedError,
  DEFAULT_HOW_TO_RESOLVE,
  deviceGiver,
  NOTICE_BUZZ_URGENCY,
  requestAnswerId,
} from '../../../../contract/v2/index.ts';
import { AskUnavailableError } from '../../../../daemon/lib/store/ports.ts';
import { AsksRetentionDb } from '../../../../daemon/adapters/store/retention-db.ts';
import { write } from '../../../support/daemon/find-rig.ts';
import { agentIn, device, human, jsonBody, NO_CALLER, routeDispatcher, warden } from './support.ts';

const FERRET = 'f-own';
/** Raises items with links, on a board of its own: the counts of the others' boards stay theirs. */
const GIVER = 'f-giver';
const OTHER = 'f-other';
const LEAD = 'f-lead';
const SUB = 'f-sub';
/** Raises items of its own to be counted, and comes under the lead after that (a ferret with a lead raises none). */
const COUNTED = 'f-counted';
const REQUEST = '0123456789abcdef0123456789abcdef';

let rig: AsksRig;
let call: ReturnType<typeof routeDispatcher>;
const leads = new Map<string, string>([[SUB, LEAD]]);
const NOW = '2026-12-08T13:00:00.000Z';

beforeAll(async () => {
  rig = await asksRig();
  rig.leads.set(SUB, LEAD);
  call = routeDispatcher(
    askRoutes(
      rig.service(),
      {
        sessions: { has: async () => true },
        subFerrets: { ...NO_SUB_FERRETS, leadOf: async id => leads.get(id), addressOf: async id => `callsign-${id}` },
        focus: { focusOf: async () => null },
        near: false,
        reach: {
          mayTouch: async (caller, target) => caller === target || leads.get(target) === caller,
          startedByWarden: async () => false,
        },
      },
      { now: () => NOW },
    ),
  );
});
afterAll(async () => await rig.dispose());

const path = (ferret: string, rest = '') => `/v1/ferrets/${ferret}/agenda${rest}`;
const send = async (ferret: string, headers: unknown, body: unknown) =>
  await call({ method: 'POST', path: path(ferret), headers: headers as never, body: JSON.stringify(body) });
const get = async (ferret: string, headers: unknown, rest = '', query: readonly (readonly [string, string])[] = []) =>
  await call({ method: 'GET', path: path(ferret, rest), headers: headers as never, query });
/** A conversation page at a cursor, as the query string names it. */
const page = async (id: string, query: Record<string, string | undefined>) =>
  await get(
    FERRET,
    human,
    `/${id}/conversation`,
    Object.entries(query).flatMap(([key, value]) => (value === undefined ? [] : [[key, value] as const])),
  );

/**
 * The ferret speaks on its item the one way left: it rewrites the item (a different premise each time) and puts its answer with it.
 */
let spoken = 0;
const speak = async (ferret: string, id: string, text: string) => {
  const read = jsonBody(await get(ferret, agentIn(ferret), `/${id}/document`)) as { document: AskDocument };
  spoken += 1;
  const document = { ...read.document, why: `${read.document.why} (${spoken})`, answer: text };
  return await call({
    method: 'PUT',
    path: path(ferret, `/${id}`),
    headers: { ...(agentIn(ferret) as object), 'x-fy-request-id': `speak-${id}-${spoken}` } as never,
    body: JSON.stringify(document),
  });
};
const ADD = {
  action: 'add',
  subject: 'Ship it?',
  why: 'The release is ready.',
  howToResolve: 'Answer yes or no.',
  ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] },
};

describe('the list is the snapshot the app reads', () => {
  test('a ferret raises, the owner reads it as a valid snapshot, answers it, and it moves to resolved', async () => {
    const added = await send(FERRET, agentIn(FERRET), ADD);
    expect([added.status, added.body]).toEqual([200, expect.anything()]);
    const board = AgendaSnapshotSchema.parse(jsonBody(added));
    expect(board.items).toHaveLength(1);
    const [raised] = board.items;
    expect([raised?.kind, raised?.subject, raised?.raisedBy, raised?.raisedBySession]).toEqual([
      'yesno',
      'Ship it?',
      'agent',
      FERRET,
    ]);

    const answered = await send(FERRET, human, {
      action: 'resolve',
      id: raised?.id,
      response: { kind: 'multiple-choice', choice: 'Yes' },
    });
    expect(answered.status).toBe(200);
    const listed = AgendaListSnapshotSchema.parse(jsonBody(await get(FERRET, human)));
    expect(listed.items).toHaveLength(0);
    expect(listed.resolved).toHaveLength(1);
    expect(listed.resolved[0]).toMatchObject({ id: raised?.id, disposition: 'done' });
    // The owner's answer is in the store's feed, by the owner.
    const feed = (await rig.service().view('asks').answers({})).rows;
    expect(feed).toEqual([]);
    const shown = await rig
      .service()
      .view('asks')
      .show(raised?.id as never);
    expect([shown?.state, shown?.answeredBy]).toEqual(['answered', 'host']);
  });

  test('the reply of an answer carries what the raiser did with it, and nothing of that kind where it only took it', async () => {
    const said: unknown[] = [];
    for (const [n, taken] of [{ did: 'Started: Wren' }, 'applied' as const].entries()) {
      const raiser = rig.service().view(`starter-${String(n)}`);
      raiser.registerSource({ apply: async () => taken });
      const id = await raiser.raise(
        {
          kind: 'choice',
          title: 'Start it?',
          why: 'w',
          raisedBy: 'daemon',
          about: { kind: 'ferret', ref: FERRET },
          options: [{ label: 'Start' }, { label: 'Not now' }],
        } as never,
        { requestId: `start-${String(n)}` },
      );
      const reply = await send(FERRET, human, {
        action: 'resolve',
        id,
        response: { kind: 'multiple-choice', choice: 'Start' },
      });
      expect(reply.status).toBe(200);
      said.push((jsonBody(reply) as { did?: string }).did);
    }
    expect(said).toEqual(['Started: Wren', undefined]);
  });

  test('an answer and a "not needed" say the id their words go to the ferret under; the giver’s device can work it out itself', async () => {
    const said: string[] = [];
    for (const [n, act] of [{ action: 'resolve' }, { action: 'dismiss' }].entries()) {
      const added = await send(GIVER, agentIn(GIVER), { ...ADD, subject: `Ship part ${n}?` });
      const { id } = AgendaSnapshotSchema.parse(jsonBody(added)).items[0] ?? {};
      const response = act.action === 'resolve' ? { response: { kind: 'multiple-choice', choice: 'Yes' } } : {};
      const headers = { ...(device('phone') as object), 'x-fy-request-id': `given-${n}` };
      const answered = jsonBody(await send(GIVER, headers, { ...act, id, ...response })) as { send?: string };
      said.push(answered.send ?? 'none');
      expect(answered.send).toBe(answerSendId(requestAnswerId(deviceGiver('phone'), `given-${n}`)));
      // An act that tells nobody names none.
      const again = await send(GIVER, agentIn(GIVER), { ...ADD, subject: `Wait for part ${n}?` });
      const waits = AgendaSnapshotSchema.parse(jsonBody(again)).items[0]?.id;
      const snoozed = await send(GIVER, human, { action: 'snooze', id: waits, until: '2026-12-09T13:00:00.000Z' });
      expect([snoozed.status, 'send' in (jsonBody(snoozed) as object)]).toEqual([200, false]);
      expect((await send(GIVER, human, { action: 'dismiss', id: waits })).status).toBe(200);
    }
    const stored = await rig.db().read<{ id: string }>('SELECT effect_id AS id FROM outbox');
    const effects = stored.ok ? stored.value.map(row => row.id) : [];
    expect(effects).toEqual(expect.arrayContaining(said));
  });

  test('`count=open` gives the numbers alone: to the owner, the ferret and its lead; a stranger reads an empty board', async () => {
    const counted = async (who: unknown) => jsonBody(await get(COUNTED, who, '', [['count', 'open']]));
    for (const subject of ['Paint the door?', 'Paint the gate?'])
      expect((await send(COUNTED, agentIn(COUNTED), { ...ADD, subject })).status).toBe(200);
    const off = AgendaSnapshotSchema.parse(jsonBody(await get(COUNTED, human))).items[0]?.id;
    const until = '2999-01-01T00:00:00.000Z';
    expect((await send(COUNTED, human, { action: 'snooze', id: off, until })).status).toBe(200);
    leads.set(COUNTED, LEAD);
    for (const who of [human, device('phone'), agentIn(COUNTED), agentIn(LEAD)])
      expect(await counted(who)).toEqual({ open: 1, putOff: 1 });
    expect(await counted(agentIn(OTHER))).toEqual({ open: 0, putOff: 0 });
    // `list=open` names the same rows, to the same readers.
    const listed = async (who: unknown) =>
      jsonBody(await get(COUNTED, who, '', [['list', 'open']])) as unknown as OpenItems;
    for (const who of [human, device('phone'), agentIn(COUNTED), agentIn(LEAD)]) {
      const { items, ...count } = await listed(who);
      expect(count).toEqual({ open: 1, putOff: 1 });
      expect(items.map(each => [each.title, each.waiting]).sort()).toEqual([
        ['Paint the door?', 'snoozed'],
        ['Paint the gate?', 'owner'],
      ]);
    }
    expect(await listed(agentIn(OTHER))).toEqual({ items: [], open: 0, putOff: 0 });
  });

  test('an option keeps the words the command line gave it (optionDetails), for the page to draw', async () => {
    const made = await send(FERRET, agentIn(FERRET), {
      ...ADD,
      subject: 'Which login?',
      ask: { kind: 'multiple-choice', options: [{ label: 'Work' }, { label: 'Home' }] },
      optionDetails: [{ label: 'Work', detail: 'The company plan.\nBilled monthly.' }],
    });
    expect(made.status).toBe(200);
    const id = AgendaSnapshotSchema.parse(jsonBody(made)).items.find(item => item.subject === 'Which login?')?.id;
    const shown = await rig
      .service()
      .view('asks')
      .show(id as never);
    expect(shown?.options).toEqual([
      { label: 'Work', description: 'The company plan. Billed monthly.' },
      { label: 'Home' },
    ]);
  });

  test('a device answers as itself, a snoozed ask is parked, unsnooze brings it back, and a ferret withdraws its own', async () => {
    const added = AgendaSnapshotSchema.parse(
      jsonBody(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Second' })),
    );
    const id = added.items.find(item => item.subject === 'Second')?.id as string;
    const snoozed = await send(FERRET, device('phone'), { action: 'snooze', id, until: '2999-01-01T00:00:00.000Z' });
    const parked = AgendaSnapshotSchema.parse(jsonBody(snoozed)).items.find(item => item.id === id);
    expect(parked?.parked?.reason).toBe('snoozed');
    const back = AgendaSnapshotSchema.parse(jsonBody(await send(FERRET, device('phone'), { action: 'unsnooze', id })));
    expect(back.items.find(item => item.id === id)?.parked).toBeUndefined();
    const withdrawn = AgendaSnapshotSchema.parse(
      jsonBody(await send(FERRET, agentIn(FERRET), { action: 'dismiss', id })),
    );
    expect(withdrawn.items.find(item => item.id === id)).toBeUndefined();
    expect(
      (
        await rig
          .service()
          .view('asks')
          .show(id as never)
      )?.closeReason,
    ).toBe('withdrawn');
  });
});

const REMOVED_ACTIONS = ['edit', 'progress', 'needs-info', 'discuss', 'surface', 'rest', 'log', 'merge', 'split'];

describe('verbs 5.0 removed are refused as an invalid request (no special 410), whoever asks', () => {
  for (const action of [...REMOVED_ACTIONS, 'resolve-with-confirms']) {
    test(`${action}`, async () => {
      const body =
        action === 'resolve-with-confirms'
          ? { ...ADD, confirms: 'config/x.yaml' }
          : {
              action,
              id: 'A1',
              step: 0,
              done: true,
              note: 'n',
              why: 'w',
              from: 'A2',
              text: 't',
              mode: 'reply',
              item: ADD,
            };
      for (const who of [human, agentIn(FERRET)]) {
        const answer = await send(FERRET, who, body);
        // A body with `confirms` is refused by the schema itself, never taken with the field passed over.
        expect([action, answer.status]).toEqual([action, 400]);
        expect(answer.body).not.toContain('removed in 5.0');
      }
    });
  }
});

describe('a removed verb never wakes an item that is put off', () => {
  test.each(REMOVED_ACTIONS)('%s, with a whole body, is refused and the item stays put off', async action => {
    const added = AgendaSnapshotSchema.parse(
      jsonBody(await send(FERRET, agentIn(FERRET), { ...ADD, subject: `Put off ${action}` })),
    );
    const id = added.items.find(item => item.subject === `Put off ${action}`)?.id as string;
    await send(FERRET, device('phone'), { action: 'snooze', id, until: '2999-01-01T00:00:00.000Z' });
    const whole = {
      action,
      id,
      step: 0,
      done: true,
      note: 'n',
      why: 'w',
      from: 'A2',
      text: 't',
      mode: 'reply',
      item: ADD,
    };
    for (const who of [human, agentIn(FERRET)]) expect((await send(FERRET, who, whole)).status).toBe(400);
    const shown = await rig
      .service()
      .view('asks')
      .show(id as never);
    expect(shown?.waiting).toBe('snoozed');
    // The rig is shared by the file: a ferret holds only so many open asks, so this one is closed again.
    await send(FERRET, agentIn(FERRET), { action: 'dismiss', id });
  });
});

describe('who may do what', () => {
  test('a ferret writes only its own board; a stranger’s ask reads as an absent one on every route, byte for byte', async () => {
    const mine = AgendaSnapshotSchema.parse(
      jsonBody(await send(OTHER, agentIn(OTHER), { ...ADD, subject: 'Other’s' })),
    );
    const id = mine.items[0]?.id as string;
    // Writing another ferret's board is refused.
    expect((await send(OTHER, agentIn(FERRET), ADD)).status).toBe(403);
    // The ask is not on FERRET's board: reading it there, or touching it there, is the same 404 an absent id gets.
    for (const suffix of ['', '/conversation', '/versions', '/versions/1']) {
      const hidden = await get(FERRET, agentIn(FERRET), `/${id}${suffix}`);
      const absent = await get(FERRET, agentIn(FERRET), `/A9999${suffix}`);
      expect([suffix, hidden.status, hidden.body.replaceAll(id, '<ID>')]).toEqual([
        suffix,
        absent.status,
        absent.body.replaceAll('A9999', '<ID>'),
      ]);
      expect(hidden.status).toBe(404);
    }
    for (const body of [
      { action: 'dismiss', id },
      { action: 'resolve', id },
      { action: 'snooze', id, until: '2999-01-01T00:00:00.000Z' },
    ]) {
      const refused = await send(FERRET, agentIn(FERRET), body);
      const absent = await send(FERRET, agentIn(FERRET), { ...body, id: 'A9999' });
      expect([body.action, refused.status, refused.body.replaceAll(id, '<ID>')]).toEqual([
        body.action,
        absent.status,
        absent.body.replaceAll('A9999', '<ID>'),
      ]);
    }
    // And a ferret never answers its own ask as the owner.
    const own = AgendaSnapshotSchema.parse(jsonBody(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Mine' })));
    const ownId = own.items.find(item => item.subject === 'Mine')?.id as string;
    const answered = await send(FERRET, agentIn(FERRET), {
      action: 'resolve',
      id: ownId,
      note: 'not needed any more',
      response: { kind: 'multiple-choice', choice: 'Yes' },
    });
    // A ferret "resolving" its own ask withdraws it: it never records an owner answer.
    expect(answered.status).toBe(200);
    expect(
      (
        await rig
          .service()
          .view('asks')
          .show(ownId as never)
      )?.answeredBy,
    ).toBeUndefined();
  });

  test('a sub-ferret may not raise: the refusal names its lead’s callsign and nothing is raised', async () => {
    const refused = await send(SUB, agentIn(SUB), ADD);
    expect(refused.status).toBe(403);
    expect(refused.body).toContain('You are a sub-ferret');
    expect(refused.body).toContain(`fy send callsign-${LEAD}`);
    expect(AgendaSnapshotSchema.parse(jsonBody(await get(SUB, human))).items).toHaveLength(0);
  });

  test('the machine agenda is not a ferret board', async () => {
    expect((await get('machine-agenda', human)).status).toBe(404);
  });
});

describe('a Warden ask: the owner reads it whole, its lineage reads three sentences, a stranger reads nothing', () => {
  const SECRET = 'FIXTURE investigator says the stranger spent $987.654';
  test('by caller', async () => {
    const warden = rig.service().view('warden');
    const ref = await warden.raise(
      {
        kind: 'notice',
        title: `Warden flag for ${SUB}`,
        why: SECRET,
        howToResolve: 'FIXTURE remedy',
        context: 'FIXTURE context',
        about: { kind: 'ferret', ref: SUB },
        raisedBy: 'daemon',
      },
      { requestId: 'w1' },
    );
    const owner = await get(SUB, human, `/${ref}`);
    expect(owner.status).toBe(200);
    expect(owner.body).toContain(SECRET);
    const lead = await get(SUB, agentIn(LEAD), `/${ref}`);
    expect(lead.status).toBe(200);
    expect(lead.body).not.toContain('987.654');
    expect(lead.body).toContain('The Warden asked the owner to look at this.');
    const board = await get(SUB, agentIn(LEAD));
    expect(board.body).not.toContain('987.654');
    expect(AgendaSnapshotSchema.parse(jsonBody(board)).items.map(item => item.id)).toContain(ref);
    // A stranger: the ask is not there, and the board has no gap in it.
    const stranger = await get(SUB, agentIn(OTHER), `/${ref}`);
    const absent = await get(SUB, agentIn(OTHER), '/A9999');
    expect([stranger.status, stranger.body.replaceAll(ref, '<ID>')]).toEqual([
      404,
      absent.body.replaceAll('A9999', '<ID>'),
    ]);
    expect((await get(SUB, agentIn(OTHER))).body).not.toContain('987.654');
    expect(
      AgendaSnapshotSchema.parse(jsonBody(await get(SUB, agentIn(OTHER)))).items.map(item => item.id),
    ).not.toContain(ref);
  });
});

describe('a Vault input card (the same test as the v1 path, on the real store)', () => {
  test('raise + list + owner dismiss closes + no secret in the snapshot', async () => {
    const vault = rig.service().view('vault');
    const ref = await vault.raise(
      {
        kind: 'input',
        title: 'Input request',
        why: 'sk-FIXTURE-SECRET-NAME is wanted by the ferret',
        context: 'The agent says: paste the sk-FIXTURE token',
        about: { kind: 'ferret', ref: FERRET },
        raisedBy: 'daemon',
        urgency: 2,
      },
      { requestId: 'v1', raiseKey: `vault.input:${REQUEST}` },
    );
    const listed = AgendaListSnapshotSchema.parse(jsonBody(await get(FERRET, human)));
    const card = listed.items.find(item => item.id === ref);
    expect(card?.kind).toBe('input');
    expect((card as { input?: { requestId: string } }).input).toEqual({ requestId: REQUEST });
    // The compressed list carries fixed sentences, never the ferret's or the daemon's words about the target.
    const compressed = (await get(FERRET, human)).body;
    expect(compressed).not.toContain('sk-FIXTURE');
    // The generic answer is refused: the value is typed on the input's own form.
    const refused = await send(FERRET, human, {
      action: 'resolve',
      id: ref,
      response: { kind: 'open-question', answer: 'sk-live-123' },
    });
    expect(refused.status).toBe(400);
    // The owner's dismissal closes the card, and the Vault hears it, by the owner, in its feed.
    const dismissed = await send(FERRET, human, { action: 'dismiss', id: ref });
    expect(dismissed.status).toBe(200);
    expect(AgendaSnapshotSchema.parse(jsonBody(dismissed)).items.find(item => item.id === ref)).toBeUndefined();
    const feed = (await vault.answers({ raiseKey: `vault.input:${REQUEST}` })).rows;
    expect(feed.map(row => [row.by, row.answer.effect])).toEqual([['host', 'dismiss']]);
    expect(JSON.stringify(feed)).not.toContain('sk-live-123');
  });
});

describe('the brief, the focus and the ferret’s own words', () => {
  test('the short title is the heading, the one-line ask opens what the owner is to do, and a notice keeps its words', async () => {
    const raise = async (over: Record<string, unknown>) => {
      const board = AgendaSnapshotSchema.parse(jsonBody(await send(FERRET, agentIn(FERRET), { ...ADD, ...over })));
      const made = board.items.toSorted((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1)))[0];
      return await rig
        .service()
        .view('asks')
        .show(made?.id as never);
    };
    const titled = await raise({ title: 'Release 5', subject: 'Ship the release before the weekend?' });
    expect([titled?.title, titled?.howToResolve]).toEqual([
      'Release 5',
      'Ship the release before the weekend?\n\nAnswer yes or no.',
    ]);
    const stock = await raise({ title: 'Release 6', subject: 'Ship that too?', howToResolve: DEFAULT_HOW_TO_RESOLVE });
    expect(stock?.howToResolve).toBe('Ship that too?');
    const long = 'Step by step. '.repeat(146).trim();
    const full = await raise({ title: 'Release 7', subject: 'Ship the third one?', howToResolve: long });
    expect([full?.title, full?.howToResolve]).toEqual(['Ship the third one?', long]);
    const notice = await raise({
      title: 'Relay',
      subject: 'The relay is back',
      howToResolve: 'Nothing to do.',
      ask: undefined,
      source: 'agent-raised',
      kind: 'info',
      surface: true,
      notice: true,
    });
    expect([notice?.type, notice?.title, notice?.howToResolve]).toEqual([
      'notice',
      'The relay is back',
      'Nothing to do.',
    ]);
  });

  /** An item raised with links beside its text: the tabs it is stored with, and what the daemon said of it. */
  const raisedWith = async (subject: string, more: Record<string, unknown>) => {
    const added = await send(GIVER, agentIn(GIVER), { ...ADD, subject, ...more });
    expect([added.status, added.body]).toEqual([200, expect.anything()]);
    const read = jsonBody(added) as { items: { id: string; subject: string }[]; warnings?: string[] };
    const id = read.items.find(item => item.subject === subject)?.id;
    const { rows } = await rig
      .service()
      .view('asks')
      .child(id as never, 'tabs');
    return { tabs: rows.map(row => [row.tab, row.body]), warnings: read.warnings ?? [] };
  };

  test('a link given beside the text is kept on the item by its name, its address and its meaning, unless a shown sentence holds it', async () => {
    const { tabs, warnings } = await raisedWith('Which seeds do we order?', {
      whereWeAre: 'The list is in [the seed list](https://example.test/seeds/12).',
      context: 'A long background may be folded: https://example.test/plan',
      links: [
        { label: 'Seeds', target: 'https://example.test/seeds/12', meaning: 'What we grow' },
        { label: 'Seeds of last year', target: 'https://example.test/seeds/1', meaning: 'What we grew' },
        { label: 'Plan [2]', target: 'https://example.test/plan', meaning: 'Where each\nbed goes' },
        { target: 'https://example.test/bare' },
        { label: 'Task', target: '&F12' },
      ],
    });
    expect(tabs).toEqual([
      ['Where we are', 'The list is in [the seed list](https://example.test/seeds/12).'],
      [
        'Links',
        [
          '- [Seeds of last year](<https://example.test/seeds/1>): What we grew',
          '- [Plan \\[2\\]](<https://example.test/plan>): Where each bed goes',
          '- [https://example.test/bare](<https://example.test/bare>)',
          '- Task · &F12',
        ].join('\n'),
      ],
    ]);
    expect(warnings.filter(each => each.startsWith('links without a meaning'))).toHaveLength(1);
  });

  test('advice on how to write is for a ferret: the owner who raises the same item gets none', async () => {
    const same = { ...ADD, links: [{ label: 'Pond', target: 'https://example.test/pond' }] };
    const advice = [];
    for (const [caller, subject] of [
      [agentIn(GIVER), 'Which pond do we dig?'],
      [human, 'Which pond do we fill?'],
    ] as const) {
      const added = await send(GIVER, caller, { ...same, subject });
      expect(added.status).toBe(200);
      const read = jsonBody(added) as { items: { subject: string }[]; warnings?: string[] };
      expect(read.items.map(item => item.subject)).toContain(subject);
      advice.push(read.warnings?.some(each => each.startsWith('links without a meaning')) ?? 'none');
    }
    expect(advice).toEqual([true, 'none']);
  });

  test('a link named only where the page draws plain words, or nothing, is listed: a recommendation, a notice’s ask, a why that says the title again', async () => {
    const links = [{ label: 'Plan', target: 'https://example.test/pond' }];
    const listed = [['Links', '- [Plan](<https://example.test/pond>)']];
    const said = 'Read https://example.test/pond';
    const picked = await raisedWith('Is the pond plan right?', { recommendation: { decision: said }, links });
    const notice = await raisedWith('The pond is planned.', {
      kind: 'info',
      ask: undefined,
      howToResolve: said,
      links,
    });
    const again = await raisedWith(said, { why: said, links });
    expect([picked.tabs, notice.tabs, again.tabs]).toEqual([listed, listed, listed]);
  });

  test('an item whose links are all in its sentences gets no tab for them', async () => {
    const { tabs } = await raisedWith('Is the greenhouse plan right?', {
      why: 'Read [the plan](https://example.test/greenhouse).',
      links: [{ label: 'Plan', target: 'https://example.test/greenhouse' }],
    });
    expect(tabs).toEqual([]);
  });

  test('a tab of the ferret called links keeps its words, and an item with no room for a tab more is still raised with its links', async () => {
    const link = { label: 'Shed', target: 'https://example.test/shed' };
    const own = await raisedWith('Which shed do we paint?', {
      tabs: [{ id: 'links', name: 'links', body: 'My own.' }],
      links: [link],
    });
    expect(own.tabs).toEqual([['links', 'My own.\n\n- [Shed](<https://example.test/shed>)']]);
    const full = await raisedWith('Which fence do we mend?', {
      whereWeAre: 'Two fences are down.',
      tabs: [1, 2, 3, 4, 5].map(n => ({ id: `t${n}`, name: `Fence ${n}`, body: 'b' })),
      links: [link],
    });
    expect(full.tabs).toHaveLength(6);
    expect(full.tabs[0]).toEqual(['Where we are', 'Two fences are down.\n\n- [Shed](<https://example.test/shed>)']);
  });

  test('the situation and the facts land in the context, the full picture in a tab, and the ferret’s answer is a message', async () => {
    const added = await send(FERRET, agentIn(FERRET), {
      ...ADD,
      subject: 'Briefed',
      premise: 'The relay ships Friday',
      context: 'Two regions are near',
      decided: 'Use TLS',
      whereWeAre: 'Waiting on the region',
      body: 'The long story',
      recommendation: { decision: 'Pick the first', why: 'It is closer' },
    });
    expect([added.status, added.body]).toEqual([200, expect.anything()]);
    const id = AgendaSnapshotSchema.parse(jsonBody(added)).items.find(item => item.subject === 'Briefed')?.id as string;
    const shown = await rig
      .service()
      .view('asks')
      .show(id as never);
    expect(shown?.context).toContain('The relay ships Friday');
    expect(shown?.context).toContain('Two regions are near');
    expect(shown?.context).toContain('Decided: Use TLS');
    expect(shown?.recommendation).toBe('Pick the first — It is closer');
    const tabs = (
      await rig
        .service()
        .view('asks')
        .child(id as never, 'tabs')
    ).rows.map(tab => tab.tab);
    expect(tabs).toEqual(['Where we are', 'Full picture']);

    const said = await speak(FERRET, id, 'Going with the first.');
    expect(said.status).toBe(200);
    const page = jsonBody(await get(FERRET, human, `/${id}/conversation`));
    expect(page).toMatchObject({ total: 1, index: 0, entry: { by: 'ferret', text: 'Going with the first.' } });
    // Nobody else speaks for the ferret, and an edit that is anything but its own words is gone.
    expect((await send(FERRET, agentIn(FERRET), { action: 'edit', id, questionAnswer: 'x' })).status).toBe(410);
    expect((await send(FERRET, agentIn(FERRET), { action: 'edit', id, subject: 'new' })).status).toBe(400);
  });

  test('an ask raised by a lead is tied to the task Board says it focuses on, and an unknown ferret has no board', async () => {
    const focused = routeDispatcher(
      askRoutes(
        rig.service(),
        {
          sessions: { has: async id => id !== 'ghost' },
          subFerrets: NO_SUB_FERRETS,
          focus: { focusOf: async () => ({ id: 'F12' }) },
          reach: { mayTouch: async () => true, startedByWarden: async () => false },
        },
        { now: () => NOW },
      ),
    );
    const added = await focused({
      method: 'POST',
      path: path('f-focus'),
      headers: agentIn('f-focus') as never,
      body: JSON.stringify({ ...ADD, subject: 'Focused' }),
    });
    expect(added.status).toBe(200);
    const id = AgendaSnapshotSchema.parse(jsonBody(added)).items.find(item => item.subject === 'Focused')?.id as string;
    const shown = await rig
      .service()
      .view('asks')
      .show(id as never);
    expect(shown?.about).toEqual({ kind: 'task', ref: 'F12' });
    const ghost = await focused({
      method: 'POST',
      path: path('ghost'),
      headers: human as never,
      body: JSON.stringify(ADD),
    });
    expect(ghost.status).toBe(404);
  });

  test('only the owner gives an item to a ferret, and it goes to the ferret the address names', async () => {
    const given: string[] = [];
    const giving = routeDispatcher(
      askRoutes(
        rig.service(),
        {
          sessions: { has: async () => true },
          subFerrets: NO_SUB_FERRETS,
          focus: { focusOf: async () => null },
          reach: { mayTouch: async () => true, startedByWarden: async () => false },
          give: async (ref, ferret) => void given.push(`${String(ref)} ${ferret}`),
        },
        { now: () => NOW },
      ),
    );
    const give = async (headers: unknown) =>
      await giving({
        method: 'POST',
        path: path(OTHER),
        headers: headers as never,
        body: JSON.stringify({ action: 'give', id: 'A7' }),
      });
    expect((await give(agentIn(OTHER))).status).toBe(403);
    expect(given).toEqual([]);
    expect((await give(device('phone'))).status).toBe(200);
    expect(given).toEqual(['A7 f-other']);
  });
});

const idOf = (made: Awaited<ReturnType<typeof send>>, subject: string): string =>
  AgendaSnapshotSchema.parse(jsonBody(made)).items.find(item => item.subject === subject)?.id as string;

describe('the versions of an ask', () => {
  test('only the owner gives an item to a ferret, and it goes to the ferret the address names', async () => {
    const given: string[] = [];
    const giving = routeDispatcher(
      askRoutes(
        rig.service(),
        {
          sessions: { has: async () => true },
          subFerrets: NO_SUB_FERRETS,
          focus: { focusOf: async () => null },
          reach: { mayTouch: async () => true, startedByWarden: async () => false },
          give: async (ref, ferret) => void given.push(`${String(ref)} ${ferret}`),
        },
        { now: () => NOW },
      ),
    );
    const give = async (headers: unknown) =>
      await giving({
        method: 'POST',
        path: path(OTHER),
        headers: headers as never,
        body: JSON.stringify({ action: 'give', id: 'A7' }),
      });
    expect((await give(agentIn(OTHER))).status).toBe(403);
    expect(given).toEqual([]);
    expect((await give(device('phone'))).status).toBe(200);
    expect(given).toEqual(['A7 f-other']);
  });

  test('a list and one version read back as the item the ask was, and an answered ask’s last version is addressed', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Versioned' }), 'Versioned');
    const listed = jsonBody(await get(FERRET, human, `/${id}/versions`)) as {
      latest: number;
      versions: { version: number; by: string; change: string; lifecycle: string }[];
    };
    expect(listed).toMatchObject({
      latest: 1,
      versions: [{ version: 1, by: 'ferret', change: 'created', lifecycle: 'active' }],
    });
    const first = jsonBody(await get(FERRET, human, `/${id}/versions/1`)) as {
      lifecycle: string;
      item: { subject: string };
    };
    expect([first.lifecycle, first.item.subject]).toEqual(['active', 'Versioned']);

    await send(FERRET, human, { action: 'resolve', id, response: { kind: 'multiple-choice', choice: 'No' } });
    const after = jsonBody(await get(FERRET, human, `/${id}/versions/1`)) as {
      lifecycle: string;
      item: { disposition?: string };
    };
    expect([after.lifecycle, after.item.disposition]).toEqual(['addressed', 'done']);
    const done = jsonBody(await get(FERRET, human, `/${id}/versions`)) as { versions: { lifecycle: string }[] };
    expect(done.versions.at(-1)?.lifecycle).toBe('addressed');
  });

  test('a version number that is no number is 400; one that was never kept is the same 404 as an absent ask', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Versions bad' }), 'Versions bad');
    for (const bad of ['0', 'x', '1.5']) expect((await get(FERRET, human, `/${id}/versions/${bad}`)).status).toBe(400);
    expect((await get(FERRET, human, `/${id}/versions/9`)).status).toBe(404);
    expect((await get(FERRET, human, '/A9999/versions')).status).toBe(404);
  });

  test('a Warden ask’s versions and one version give its lineage no words of the investigator', async () => {
    const ref = await rig
      .service()
      .view('warden')
      .raise(
        {
          kind: 'notice',
          title: `Warden flag for ${SUB}`,
          why: 'FIXTURE secret 24680',
          about: { kind: 'ferret', ref: SUB },
          raisedBy: 'daemon',
        },
        { requestId: 'w-versions' },
      );
    const list = await get(SUB, agentIn(LEAD), `/${ref}/versions`);
    expect(list.status).toBe(200);
    expect((jsonBody(list) as { versions: unknown[] }).versions).toEqual([]);
    const one = await get(SUB, agentIn(LEAD), `/${ref}/versions/1`);
    expect(one.status).toBe(200);
    expect(one.body).not.toContain('24680');
    expect(one.body).toContain('The Warden asked the owner to look at this.');
    expect((await get(SUB, human, `/${ref}/versions/1`)).body).toContain('24680');
  });
});

describe('the conversation of an ask, a page at a time', () => {
  test('an empty thread is one empty page, a long message is paged, and a cursor off the thread is 400', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Chatty' }), 'Chatty');
    expect(jsonBody(await get(FERRET, human, `/${id}/conversation`))).toMatchObject({ total: 0, index: 0, offset: 0 });
    await speak(FERRET, id, 'w'.repeat(2_048));
    await speak(FERRET, id, 'second');
    const first = jsonBody(await get(FERRET, human, `/${id}/conversation`)) as {
      total: number;
      entry: { text: string };
      next: { index: number; offset: number };
    };
    // A message is kept to 2 KiB, so one page holds it whole and the cursor walks on to the next message.
    expect([first.total, first.entry.text.length, first.next]).toEqual([2, 2_048, { index: 1, offset: 0 }]);
    const rest = jsonBody(await page(id, { index: '0', offset: '2000' })) as { entry: { text: string }; next: unknown };
    expect([rest.entry.text.length, rest.next]).toEqual([48, { index: 1, offset: 0 }]);
    const last = jsonBody(await page(id, { index: '1' })) as { entry: { text: string }; next?: unknown };
    expect([last.entry.text, last.next]).toEqual(['second', undefined]);
    for (const query of [{ index: '3' }, { index: '0', offset: '99999' }, { index: '2', offset: '1' }, { index: '-1' }])
      expect((await page(id, query)).status).toBe(400);
    expect((await get(FERRET, human, '/A9999/conversation')).status).toBe(404);
  });

  /** Writes `count` messages of `text` straight into a thread, the way a long conversation builds up. */
  const fill = async (id: string, count: number, text: (n: number) => string) => {
    for (let from = 1; from <= count; from += 25)
      await write(
        rig,
        Array.from({ length: Math.min(25, count - from + 1) }, (_, i) => ({
          sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) VALUES (?, ?, ?, ?, ?)',
          params: [Number(id.slice(1)), from + i, 'host', text(from + i), '2026-12-08T00:00:00.000Z'],
        })),
      );
  };

  test('M1: a thread of 101 messages reports its whole length and serves the last one by its index', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Long thread' }), 'Long thread');
    await fill(id, 101, n => `message ${n}`);
    const first = jsonBody(await page(id, {})) as { total: number; truncated?: true; next: unknown };
    expect([first.total, first.truncated, first.next]).toEqual([101, undefined, { index: 1, offset: 0 }]);
    const last = jsonBody(await page(id, { index: '100' })) as {
      total: number;
      entry: { text: string };
      next?: unknown;
    };
    expect([last.total, last.entry.text, last.next]).toEqual([101, 'message 101', undefined]);
    const end = jsonBody(await page(id, { index: '101' })) as { total: number; entry?: unknown };
    expect([end.total, end.entry]).toEqual([101, undefined]);
    expect((await page(id, { index: '102' })).status).toBe(400);
  });

  test('M1: 40 long control-character messages (several child pages) are counted whole and a late index is served', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Control thread' }), 'Control thread');
    await fill(id, 40, n => `a${'\u0001'.repeat(2_000)}${n}`);
    const first = jsonBody(await page(id, {})) as { total: number; truncated?: true };
    expect([first.total, first.truncated]).toEqual([40, undefined]);
    const late = jsonBody(await page(id, { index: '39' })) as { entry: { text: string }; next?: unknown };
    expect(late.entry.text.endsWith('40')).toBe(true);
    expect(late.next).toBeUndefined();
    expect((await page(id, { index: '41' })).status).toBe(400);
  });

  test('M1: a thread longer than the count walks says so (a floor, truncated) and still serves a late index', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Huge thread' }), 'Huge thread');
    await fill(id, 150, n => `a${'\u0001'.repeat(2_000)}${n}`);
    const first = jsonBody(await page(id, {})) as { total: number; truncated?: true };
    expect(first.truncated).toBe(true);
    expect(first.total).toBeGreaterThanOrEqual(16);
    expect(first.total).toBeLessThan(150);
    const late = jsonBody(await page(id, { index: '149' })) as {
      total: number;
      truncated?: true;
      entry: { text: string };
    };
    expect([late.entry.text.endsWith('150'), late.total, late.truncated]).toEqual([true, 150, true]);
    // The end of a thread nobody counted is not guessed: an index with no message is refused.
    expect((await page(id, { index: '150' })).status).toBe(400);
  });

  test('a Warden ask’s conversation is an empty thread to a ferret', async () => {
    const ref = await rig
      .service()
      .view('warden')
      .raise(
        {
          kind: 'notice',
          title: `Warden flag for ${SUB}`,
          why: 'FIXTURE',
          about: { kind: 'ferret', ref: SUB },
          raisedBy: 'daemon',
        },
        { requestId: 'w-conversation' },
      );
    expect(jsonBody(await get(SUB, agentIn(LEAD), `/${ref}/conversation`))).toMatchObject({ total: 0 });
  });
});

describe('every kind of ask is raised and answered in the words the app sends', () => {
  const FORM = [
    { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'eu' }, { label: 'us' }] },
    { id: 'tags', type: 'many', label: 'Which tags?', options: [{ label: 'a' }, { label: 'b' }] },
  ];
  const cases: readonly [string, Record<string, unknown>, Record<string, unknown> | undefined, AskKind][] = [
    ['permission', { ask: { kind: 'permission' } }, { kind: 'permission', decision: 'approve' }, 'permission'],
    ['review good', { ask: { kind: 'answer-review' } }, { kind: 'answer-review', verdict: 'good' }, 'review'],
    [
      'review clarify',
      { ask: { kind: 'answer-review' } },
      { kind: 'answer-review', verdict: 'clarify', clarification: 'more please' },
      'review',
    ],
    ['open question', { ask: { kind: 'open-question' } }, { kind: 'open-question', answer: 'eu-west' }, 'reply'],
    [
      'form',
      { ask: { kind: 'open-question' }, fields: FORM },
      {
        kind: 'form',
        answers: [
          { id: 'region', picked: 'eu' },
          { id: 'tags', picked: ['a', 'b'] },
        ],
      },
      'form',
    ],
    ['task', { ask: { kind: 'task' } }, undefined, 'task'],
    [
      'a choice of three',
      { ask: { kind: 'multiple-choice', options: [{ label: 'x' }, { label: 'y' }, { label: 'z' }] } },
      { kind: 'multiple-choice', choice: 'y' },
      'choice',
    ],
  ];
  for (const [name, shape, response, kind] of cases)
    test(name, async () => {
      const subject = `Kind ${name}`;
      const { ask: _drop, ...plain } = ADD;
      const made = await send(FERRET, agentIn(FERRET), {
        ...plain,
        ...shape,
        subject,
        ...(name === 'form' ? { kind: 'form' } : {}),
      });
      expect([made.status, made.body.slice(0, 200)]).toEqual([200, expect.anything()]);
      const id = idOf(made, subject);
      expect(
        (
          await rig
            .service()
            .view('asks')
            .show(id as never)
        )?.type,
      ).toBe(kind);
      const answered = await send(FERRET, human, {
        action: 'resolve',
        id,
        ...(response === undefined ? { note: 'done it' } : { response }),
      });
      expect([name, answered.status]).toEqual([name, 200]);
      expect(
        (
          await rig
            .service()
            .view('asks')
            .show(id as never)
        )?.state,
      ).toBe('answered');
    });
});

describe('an older form answered as words (what the page sends)', () => {
  test('ids 1 and Region-a read back with their fields, and the numbered words are stored exactly as the ferret reads them', async () => {
    const fields = [
      { id: '1', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
      {
        id: 'Region-a',
        type: 'many',
        label: 'Which alerts?',
        name: 'Alerts',
        options: [{ label: 'Page' }, { label: 'Mail' }],
      },
      { id: '3', type: 'text', label: 'Anything else?' },
    ];
    const subject = 'Older form as words';
    const { ask: _drop, ...plain } = ADD;
    const made = await send(FERRET, agentIn(FERRET), {
      ...plain,
      ask: { kind: 'open-question' },
      fields,
      subject,
      kind: 'form',
    });
    expect(made.status).toBe(200);
    const id = idOf(made, subject);
    // The page reads the questions from the ferret's own item, never from the whole ask.
    const item = jsonBody(await get(FERRET, human, `/${id}`)) as { fields?: { id: string }[] };
    expect(item.fields?.map(field => field.id)).toEqual(['1', 'Region-a', '3']);
    const words = formWords(fields as never, [
      { id: '1', picked: 'EU' },
      { id: 'Region-a', picked: ['Page', 'Mail'] },
    ]);
    expect(words).toBe('1. Which region: EU\n2. Alerts: Page, Mail\n3. Anything else: (skipped)');
    const answered = await send(FERRET, human, {
      action: 'resolve',
      id,
      response: { kind: 'open-question', answer: words },
    });
    expect(answered.status).toBe(200);
    const shown = await rig
      .service()
      .view('asks')
      .show(id as never);
    expect(shown?.state).toBe('answered');
    expect(JSON.stringify(shown?.answer)).toContain(JSON.stringify(words).slice(1, -1));
  });
});

describe('what a request must carry, and how a refusal reads', () => {
  test('a caller with no provenance is refused, and a body that fails the contract is 400 naming the field', async () => {
    expect((await send(FERRET, warden, ADD)).status).toBe(403);
    expect((await send(FERRET, NO_CALLER, ADD)).status).toBeGreaterThanOrEqual(400);
    // Whatever the gate lets through, the route names only the owner, a device or a ferret; any other actor is refused here too.
    const as = (actor: string, credential?: unknown) => () => actorId({ actor, credential } as never);
    expect(as('admin-cli')()).toBe('host');
    expect(as('device:phone', { tokenClass: 'device', principal: { holder: 'phone-1' } })()).toBe('device:phone-1');
    expect(as('device:phone')()).toBe('device:phone');
    expect(as('warden:w1')).toThrow('provenance');
    expect(as('device: ')).toThrow('provenance');
    expect(() => actorId({} as never)).toThrow('provenance');
    const invalid = await send(FERRET, human, { action: 'dismiss' });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toContain('invalid');
    expect((await send(FERRET, human, { action: 'frobnicate' })).status).toBe(400);
  });

  test('an answer to an ask already closed is the store’s conflict, and an input card is answered in its own form', async () => {
    const id = idOf(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Twice' }), 'Twice');
    const body = { action: 'resolve', id, response: { kind: 'multiple-choice', choice: 'Yes' } };
    expect((await send(FERRET, human, body)).status).toBe(200);
    expect((await send(FERRET, human, body)).status).toBeGreaterThanOrEqual(400);
    const input = await rig
      .service()
      .view('vault')
      .raise(
        { kind: 'input', title: 'A secret', why: 'needed', about: { kind: 'ferret', ref: FERRET }, raisedBy: 'daemon' },
        { requestId: 'in-1', raiseKey: `vault.input:${'a'.repeat(32)}` },
      );
    const refused = await send(FERRET, human, { action: 'resolve', id: input });
    expect([refused.status, refused.body]).toEqual([400, expect.stringContaining('use_input_form')]);
  });
});

describe('an input card never carries what the owner typed (guarantees I14, I109)', () => {
  const inputCard = async (request: string) =>
    await rig
      .service()
      .view('vault')
      .raise(
        { kind: 'input', title: 'A secret', why: 'needed', about: { kind: 'ferret', ref: FERRET }, raisedBy: 'daemon' },
        { requestId: `in-${request.slice(0, 8)}`, raiseKey: `vault.input:${request}` },
      );

  test('I14 refuses the generic answer on an input card with use_input_form, and leaves the card open', async () => {
    const id = await inputCard('b'.repeat(32));
    const refused = await send(FERRET, human, {
      action: 'resolve',
      id,
      response: { kind: 'open-question', answer: 'hunter2-PASSWORD' },
    });
    expect([refused.status, refused.body]).toEqual([400, expect.stringContaining('use_input_form')]);
    expect(refused.body).not.toContain('hunter2-PASSWORD');
    const shown = await rig
      .service()
      .view('asks')
      .show(id as never);
    expect(shown?.state).toBe('open');
  });

  test('I14 refuses kind input on the generic add: only an input request raises an input card', async () => {
    const added = await send(FERRET, agentIn(FERRET), {
      action: 'add',
      subject: 'Type the password?',
      why: 'the sign-in needs it',
      howToResolve: 'Type it in the form',
      kind: 'input',
    });
    expect(added.status).toBe(400);
  });

  test('I109 drops the note a human sends with a dismiss, since the composer may hold a password', async () => {
    const id = await inputCard('c'.repeat(32));
    const dismissed = await send(FERRET, human, { action: 'dismiss', id, note: 'hunter2-PASSWORD' });
    expect(dismissed.status).toBe(200);
    const view = rig.service().view('asks');
    expect((await view.show(id as never))?.state).toBe('dismissed');
    const messages = JSON.stringify(await view.child(id as never, 'messages'));
    expect(messages).not.toContain('hunter2-PASSWORD');
    expect(JSON.stringify(await view.show(id as never))).not.toContain('hunter2-PASSWORD');
  });

  test('I109 drops the note a human sends with a resolve: the card is not answered either', async () => {
    const id = await inputCard('d'.repeat(32));
    const refused = await send(FERRET, human, { action: 'resolve', id, note: 'hunter2-PASSWORD' });
    expect(refused.status).toBe(400);
    const view = rig.service().view('asks');
    expect(JSON.stringify(await view.child(id as never, 'messages'))).not.toContain('hunter2-PASSWORD');
  });
});

describe('how a failure of the store reads', () => {
  const failingWith = (error: unknown) =>
    routeDispatcher(
      askRoutes(
        { view: () => ({}), row: async () => Promise.reject(error) } as never,
        {
          sessions: { has: async () => true },
          subFerrets: NO_SUB_FERRETS,
          focus: { focusOf: async () => null },
          reach: { mayTouch: async () => true, startedByWarden: async () => false },
        },
        { now: () => NOW },
      ),
    );
  const read = async (error: unknown) =>
    await failingWith(error)({ method: 'GET', path: path(FERRET, '/A1'), headers: human as never });

  test('a store that cannot answer is 503, a malformed value 400, and anything else is not hidden', async () => {
    expect((await read(new AskUnavailableError({ kind: 'timeout' } as never))).status).toBe(503);
    expect((await read(new ZodError([{ code: 'custom', message: 'bad', path: [] }]))).status).toBe(400);
    expect((await read(new AskRefusedError('too slow', 'source_timeout'))).status).toBe(503);
    expect((await read(new AskRefusedError('no', 'something_else'))).status).toBe(409);
    expect((await read(new Error('boom'))).status).toBeGreaterThanOrEqual(500);
  });
});

describe('M1: a ferret reads only its own board and its sub-ferrets’, an unrelated ferret reads an empty one', () => {
  const STRANGE = 'f-unrelated';
  test('every read route: unrelated → absent-id 404 / empty board, lead → 200, owner → 200', async () => {
    const about = rig.service().view('conversation');
    const ref = await about.raise(
      {
        kind: 'notice',
        title: 'M1 FIXTURE about the sub-ferret',
        why: 'M1 FIXTURE words only its lineage may read',
        howToResolve: 'Read it.',
        about: { kind: 'ferret', ref: SUB },
        raisedBy: 'daemon',
      },
      { requestId: 'm1-notice' },
    );
    // The unrelated ferret: the same 404 as an id that was never raised, on every id route.
    for (const suffix of ['', '/conversation', '/versions', '/versions/1']) {
      const hidden = await get(SUB, agentIn(STRANGE), `/${ref}${suffix}`);
      const absent = await get(SUB, agentIn(STRANGE), `/A9999${suffix}`);
      expect([suffix, hidden.status, hidden.body.replaceAll(ref, '<ID>')]).toEqual([
        suffix,
        404,
        absent.body.replaceAll('A9999', '<ID>'),
      ]);
    }
    // …and the list is exactly what a board with no asks reads like (no words, no gap that tells there are some).
    const stranger = await get(SUB, agentIn(STRANGE));
    expect(stranger.status).toBe(200);
    expect(stranger.body).not.toContain('M1 FIXTURE');
    const empty = await get('f-never-raised', agentIn('f-never-raised'));
    expect(stranger.body.replaceAll(SUB, '<F>')).toBe(empty.body.replaceAll('f-never-raised', '<F>'));
    // The lead and the owner read it.
    for (const who of [agentIn(LEAD), human]) {
      const board = await get(SUB, who);
      expect(AgendaSnapshotSchema.parse(jsonBody(board)).items.map(item => item.id)).toContain(ref);
      for (const suffix of ['', '/conversation', '/versions'])
        expect((await get(SUB, who, `/${ref}${suffix}`)).status).toBe(200);
    }
    // A ferret reads itself.
    expect((await get(SUB, agentIn(SUB))).status).toBe(200);
  });
});

describe('M2: a lead’s dismissal is never shown as the owner’s', () => {
  test('owner dismissal → human; lead dismissal → agent with the lead’s session; on the list and the one-item read', async () => {
    const raise = async (key: string) =>
      await rig
        .service()
        .view('conversation')
        .raise(
          {
            kind: 'notice',
            title: `M2 ${key}`,
            why: 'M2 FIXTURE',
            howToResolve: 'Clear it.',
            about: { kind: 'ferret', ref: SUB },
            raisedBy: 'daemon',
            from: SUB,
          },
          { requestId: `m2-${key}` },
        );
    const byOwner = await raise('owner');
    const byLead = await raise('lead');
    await rig
      .service()
      .view('agenda')
      .close(byOwner, { reason: 'dismissed' }, { requestId: 'm2-owner-dismiss', by: 'host' });
    await rig.service().view(LEAD).close(byLead, { reason: 'dismissed' }, { requestId: 'm2-lead-dismiss' });
    const board = AgendaListSnapshotSchema.parse(jsonBody(await get(SUB, human)));
    expect(board.resolved.find(item => item.id === byOwner)).toMatchObject({
      disposition: 'dismissed',
      resolvedBy: 'human',
    });
    expect(board.resolved.find(item => item.id === byLead)).toMatchObject({
      disposition: 'dismissed',
      resolvedBy: 'agent',
      resolvedBySession: LEAD,
    });
    const one = JSON.parse((await get(SUB, agentIn(LEAD), `/${byLead}`)).body) as Record<string, unknown>;
    expect(one).toMatchObject({ resolvedBy: 'agent', resolvedBySession: LEAD });
  });
});

describe('L5: a request id that is present but malformed is a 400, not a quiet loss of exactly-once', () => {
  test('a malformed x-fy-request-id adds nothing; an absent one is still a fresh one', async () => {
    const before = AgendaSnapshotSchema.parse(jsonBody(await get(FERRET, human))).items.length;
    const bad = await call({
      method: 'POST',
      path: path(FERRET),
      headers: { ...(agentIn(FERRET) as object), 'x-fy-request-id': 'not valid!' } as never,
      body: JSON.stringify({ ...ADD, subject: 'L5 bad id' }),
    });
    expect(bad.status).toBe(400);
    expect(AgendaSnapshotSchema.parse(jsonBody(await get(FERRET, human))).items).toHaveLength(before);
    const none = await call({
      method: 'POST',
      path: path(FERRET),
      headers: agentIn(FERRET) as never,
      body: JSON.stringify({ ...ADD, subject: 'L5 no id' }),
      withoutRequestId: true,
    });
    expect(none.status).toBe(200);
  });
});

describe('the conversation names who spoke, and a path that is no ferret id is 400', () => {
  test('owner, ferret and daemon (a lead) words each read as their own', async () => {
    const ref = await rig
      .service()
      .view('conversation')
      .raise(
        {
          kind: 'reply',
          title: 'Words',
          why: 'W FIXTURE',
          about: { kind: 'ferret', ref: SUB },
          raisedBy: 'daemon',
          from: SUB,
        },
        { requestId: 'words-1' },
      );
    await rig.service().view(LEAD).answer(ref, { effect: 'clarify', text: 'lead words' }, { requestId: 'words-lead' });
    const bys: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const entry = JSON.parse((await get(SUB, human, `/${ref}/conversation`, [['index', String(index)]])).body) as {
        entry?: { by: string };
      };
      if (entry.entry !== undefined) bys.push(entry.entry.by);
    }
    expect(bys).toEqual(['daemon']);
    // The owner's note on an ask is the owner's words.
    const second = await rig
      .service()
      .view('conversation')
      .raise(
        {
          kind: 'reply',
          title: 'Words 2',
          why: 'W FIXTURE',
          about: { kind: 'ferret', ref: SUB },
          raisedBy: 'daemon',
          from: SUB,
        },
        { requestId: 'words-2' },
      );
    await rig
      .service()
      .view('agenda')
      .answer(second, { effect: 'clarify', text: 'owner words' }, { requestId: 'words-owner', by: 'host' });
    const owner = JSON.parse((await get(SUB, human, `/${second}/conversation`)).body) as { entry: { by: string } };
    expect(owner.entry.by).toBe('owner');
    expect((await call({ method: 'GET', path: '/v1/ferrets/%E0%A4%A/agenda', headers: human as never })).status).toBe(
      400,
    );
  });
});

describe('a notice that asks for the phone (`fy notify --buzz`)', () => {
  const NOTICE = {
    action: 'add',
    source: 'agent-raised',
    subject: 'Relay is down',
    why: 'Relay is down',
    howToResolve: 'Read it in the agenda; opening it clears it.',
    kind: 'info',
    notice: true,
    surface: true,
  };

  test('is raised at the urgency Access buzzes from; a quiet notice is not', async () => {
    const loud = await send(FERRET, agentIn(FERRET), { ...NOTICE, subject: 'Buzz me', ping: true });
    const quiet = await send(FERRET, agentIn(FERRET), { ...NOTICE, subject: 'Do not buzz me' });
    const read = async (made: typeof loud, subject: string) =>
      await rig
        .service()
        .view('asks')
        .show(idOf(made, subject) as never);
    const buzzing = await read(loud, 'Buzz me');
    const silent = await read(quiet, 'Do not buzz me');
    expect([buzzing?.type, buzzing?.urgency]).toEqual(['notice', NOTICE_BUZZ_URGENCY]);
    expect([silent?.type, silent?.urgency]).toEqual(['notice', 1]);
  });

  test('sent with --no-ack its row says that it only tells; without it the row waits for a Got it', async () => {
    const rows = async () =>
      (
        await rig
          .service()
          .view('asks')
          .find({ in: `ferret:${OTHER}`, type: ['notice'], limit: 100 })
      ).rows;
    await send(OTHER, agentIn(OTHER), { ...NOTICE, subject: 'Only so you know', ack: false });
    await send(OTHER, agentIn(OTHER), { ...NOTICE, subject: 'Please see this' });
    const all = await rows();
    expect(all.find(row => row.title === 'Only so you know')?.told).toBe(true);
    expect(all.find(row => row.title === 'Please see this')).not.toHaveProperty('told');
  });

  test('a --no-ack notice sent again under the same request id stays one row', async () => {
    const again = { ...(agentIn(OTHER) as object), 'x-fy-request-id': 'told-twice' } as never;
    await send(OTHER, again, { ...NOTICE, subject: 'Sent two times', ack: false });
    await send(OTHER, again, { ...NOTICE, subject: 'Sent two times', ack: false });
    const { rows } = await rig
      .service()
      .view('asks')
      .find({ in: `ferret:${OTHER}`, limit: 100 });
    expect(rows.filter(row => row.title === 'Sent two times')).toHaveLength(1);
  });

  test('--no-ack is refused in words on anything but a notice, and together with --buzz; nothing is raised', async () => {
    const titles = async () =>
      (
        await rig
          .service()
          .view('asks')
          .find({ in: `ferret:${OTHER}`, limit: 100 })
      ).rows.map(row => row.title);
    const { notice: _notice, ...plain } = NOTICE;
    const task = await send(OTHER, agentIn(OTHER), { ...plain, subject: 'No notice at all', ack: false });
    const both = await send(OTHER, agentIn(OTHER), { ...NOTICE, subject: 'Ring and go', ping: true, ack: false });
    expect([task.status, both.status]).toEqual([400, 400]);
    expect(JSON.stringify(jsonBody(task))).toContain('only a notice');
    expect(JSON.stringify(jsonBody(both))).toContain('waits for a Got it');
    expect(await titles()).not.toContain('No notice at all');
    expect(await titles()).not.toContain('Ring and go');
  });
});

describe('R1 M1: an archived ask (closed, then old) is still read by the per-ferret routes, and still refuses acts', () => {
  test('show, versions and conversation serve it read-only; an answer to it is "not there" as before', async () => {
    const added = AgendaSnapshotSchema.parse(
      jsonBody(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Archive me' })),
    );
    const id = added.items.find(item => item.subject === 'Archive me')?.id as string;
    const answered = await send(FERRET, human, {
      action: 'resolve',
      id,
      response: { kind: 'multiple-choice', choice: 'Yes' },
    });
    expect(answered.status).toBe(200);
    expect(await new AsksRetentionDb(rig.store()).archive({ id })).toMatchObject({ result: 'archived' });
    expect(
      (
        await rig
          .service()
          .view('asks')
          .show(id as never)
      )?.state,
    ).toBe('archived');

    const shown = await get(FERRET, human, `/${id}`);
    expect(shown.status).toBe(200);
    expect(jsonBody(shown)).toMatchObject({
      id,
      subject: 'Archive me',
      disposition: 'done',
      response: { choice: 'Yes' },
      resolvedBy: 'human',
    });
    // A stranger ferret still reads an archived ask as an absent one (L7).
    const hidden = await get(OTHER, agentIn(OTHER), `/${id}`);
    const absent = await get(OTHER, agentIn(OTHER), '/A9999');
    expect([hidden.status, hidden.body.replaceAll(id, '<ID>')]).toEqual([
      absent.status,
      absent.body.replaceAll('A9999', '<ID>'),
    ]);
    expect(hidden.status).toBe(404);
    expect((await get(FERRET, human, `/${id}/versions`)).status).toBe(200);
    expect((await get(FERRET, human, `/${id}/conversation`)).status).toBe(200);

    // Acts keep refusing: a closed ask takes no answer, said as today.
    const again = await send(FERRET, human, {
      action: 'resolve',
      id,
      response: { kind: 'multiple-choice', choice: 'No' },
    });
    expect(again.status).toBe(404);
    expect(
      (
        (await rig
          .service()
          .view('asks')
          .show(id as never)) as { answer?: { choice?: string } }
      ).answer?.choice,
    ).toBe('Yes');
  });
});

describe('R1 M4: an archived ask keeps how it closed', () => {
  test('a dismissed ask that is then archived still reads as dismissed, with no answer', async () => {
    const added = AgendaSnapshotSchema.parse(
      jsonBody(await send(FERRET, agentIn(FERRET), { ...ADD, subject: 'Dismiss then archive me' })),
    );
    const id = added.items.find(item => item.subject === 'Dismiss then archive me')?.id as string;
    expect((await send(FERRET, human, { action: 'dismiss', id })).status).toBe(200);
    expect(await new AsksRetentionDb(rig.store()).archive({ id })).toMatchObject({ result: 'archived' });

    const shown = await get(FERRET, human, `/${id}`);
    expect(shown.status).toBe(200);
    const body = jsonBody(shown) as Record<string, unknown>;
    expect(body).toMatchObject({ id, disposition: 'dismissed', resolvedBy: 'human' });
    expect(body.response).toBeUndefined();
  });
});
