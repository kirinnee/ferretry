/**
 * The browser entry for the one Inbox: the REAL `PlacesPage` under the app's own stylesheets IN THE APP'S ORDER (the scene builder loads
 * every plugin's, then the design system; none is imported here again, that hid a rule the design system wins), over a scripted machine (fake rows only). The scene is a layout check, not the render check on a real daemon.
 *
 *   ?norequests=1                     no open Request (the agenda items alone)
 *   ?empty=1                           the machine holds nothing (the "All done" screen)
 *   ?cut=1                             the open read has more behind it (the group counts say "n+")
 *   ?notices=1                         notices that wait for a Got it, that only tell, and older ones; what the page sends is in `window.noticesSent`
 *   ?stale=1                           an agenda's round changes after its row was drawn (a tap is refused: "This changed.")
 *   ?item=1&wide=readable|balanced     one open item instead of the list, at this conversation width (none: full)
 *   ?topic=1[&panel=1]                a topic page's Decisions tab and its "What changed" line (panel=1: 400 px wide in any window)
 *   ?theme=studio-light|studio-dark|watercolour-light|watercolour-dark (with ?style=paint for the Paint theme)
 */
import { createRoot } from 'react-dom/client';
import { type ChangeReads, ChangesSince, deviceControls } from '@ferretry/app';
import { diffBlocks } from '@ferretry/core-asks/contract/v2';
import { RouterProvider } from '@ferretry/app/testing/router';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { TopicPage as TopicPageHost } from '../../../support/app/topic-page-host.tsx';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { MemoryAgendaOutboxBackend } from '../../../../app/features/outbox/agenda-outbox.ts';
import type { AgendaRuntime } from '../../../../app/lib/agenda-runtime.ts';
import { AgendaAnswers } from '../../../../app/lib/ask-answers.ts';
import { AskStore } from '../../../../app/lib/ask-store.ts';
import { FerretNames } from '../../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
// `?style=paint` draws it as the PAINT theme (the family before the dash is its palette): what the owner sees.
const style = params.get('style');
if (style !== null) {
  document.documentElement.dataset.style = style;
  document.documentElement.dataset.palette = theme.slice(0, theme.lastIndexOf('-'));
}
const empty = params.get('empty') === '1';
const noRequests = params.get('norequests') === '1';
/** `?full=1`: a full list for the pictures: two Requests, eight agenda items. */
const full = params.get('full') === '1';
const cut = params.get('cut') === '1';
const stale = params.get('stale') === '1';
/** `?answered=1`: under Done, items that he, a lead, the Warden and a ferret with no name answered, in a topic with a long name. */
const answered = params.get('answered') === '1';
/** How many times each agenda has been read: the first read draws the button, a later one is the tap's. */
const reads = new Map<string, number>();

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const row = (n: number, over: Record<string, unknown>) => ({
  id: `A${n}`,
  ref: `^A${n}`,
  type: 'task',
  state: 'open',
  title: `Ask ${n}`,
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'machine' },
  from: 'ferret-1',
  raisedBy: 'agent',
  at: ago(n * 7),
  ...over,
});

const OPEN_ALL = [
  row(1, {
    type: 'permission',
    title: 'Approve the spec: fast file listing on phone',
    summary: 'Adds a paged read; no new store.',
  }),
  row(2, { type: 'input', urgency: 3, request: 'own', title: 'Enter the 6-digit code GitHub just sent' }),
  row(3, { urgency: 3, request: 'own', title: 'The release login is full and no other login has the same model' }),
  row(4, { type: 'notice', urgency: 0, title: 'CI was red once; fixed by itself' }),
  row(5, { type: 'review', title: 'Look at the new Inbox and tell me if it works' }),
  row(6, {
    type: 'agenda',
    title: 'The phone file listing shipped: read the note',
    summary: 'It is built and proven.',
  }),
  row(7, {
    type: 'agenda',
    title: 'The release login was switched: read the note',
    summary: 'The first has the most room left.',
  }),
];
// `?norequests=1`: nothing here stops work, so the Inbox is the agenda items alone.
const MORE = [
  row(8, { type: 'agenda', title: 'The Inbox filter was renamed to Needs you: read the note' }),
  row(9, { type: 'review', title: 'Read the three-line summary of last night’s run' }),
  row(10, { type: 'agenda', title: 'The shorter list at 390 is the default now: read the note' }),
  row(11, { type: 'agenda', title: 'The swipe pill stays on the first row: read the note' }),
];
const OPEN_FULL = full ? [...OPEN_ALL, ...MORE] : OPEN_ALL;
const OPEN = noRequests ? OPEN_FULL.filter(each => each.type !== 'input' && each.urgency !== 3) : OPEN_FULL;
/** `?notices=1`: what waits for a Got it, what only tells (more than a phone shows), and what was there before notices counted. */
const notices = params.get('notices') === '1';
const notice = (n: number, noticeAs: string, over: Record<string, unknown>) =>
  row(n, { type: 'notice', noticeAs, version: 1, ...(noticeAs === 'told' ? { told: true } : {}), ...over });
const machine = (raiser: string) => ({ from: undefined, raisedBy: 'daemon', raiser });
const flag = (n: number, title: string) =>
  notice(n, 'counts', { ...machine('warden'), about: { kind: 'ferret', ref: `ferret-${n}` }, title });
let NOTICES = [
  row(50, { type: 'choice', title: 'Which colour for the shed door?', from: 'ferret-1' }),
  notice(51, 'counts', { title: 'The garden page is live now', from: 'ferret-2' }),
  notice(52, 'counts', { ...machine('usage'), title: 'Login “garden” has used half of its day' }),
  ...(params.get('flags') === '1'
    ? ['mira', 'nova', 'pip', 'juno', 'otto', 'fern'].map((name, at) =>
        flag(60 + at, `${name} has been quiet for two hours`),
      )
    : []),
  notice(70, 'told', { title: 'The seed list is sorted by month', from: 'ferret-1' }),
  notice(71, 'told', { ...machine('warden'), title: 'Yesterday: 12 ferrets worked, none was stuck' }),
  ...Array.from({ length: params.get('many') === '1' ? 14 : 0 }, (_, at) =>
    notice(100 + at, 'told', { title: `Small word number ${at + 1}`, from: 'ferret-1' }),
  ),
  notice(80, 'old', { title: 'The watering plan was moved to Monday', from: 'ferret-2', at: ago(3000) }),
  notice(81, 'old', { ...machine('warden'), title: 'The load of this computer was high for an hour', at: ago(4000) }),
  notice(82, 'old', { title: 'The old lantern is mended', from: 'ferret-1', at: ago(5000) }),
];
const sent: unknown[] = [];
Object.assign(window, { noticesSent: sent });
const actOn = (body: { readonly act: string; readonly asks: readonly { readonly id: string }[] }) => {
  sent.push(body);
  const named = new Set(body.asks.map(each => each.id));
  NOTICES = NOTICES.flatMap(each =>
    !named.has(each.id) ? [each] : body.act === 'seen' ? [{ ...each, noticeAs: 'seen' }] : [],
  ) as typeof NOTICES;
  return { done: [...named] };
};
const TOPICS = [
  row(40, { type: 'topic', title: 'Phone file speed', from: 'lead', at: ago(12) }),
  row(41, {
    type: 'topic',
    title: answered ? 'The garden shed and everything that has to be ready before the first frost' : 'Release 5.0',
    from: 'lead',
    at: ago(600),
  }),
];
const CLOSED = answered
  ? [
      row(30, { state: 'answered', title: 'Paint the shed door green', at: ago(7), answeredBy: 'ferret-2' }),
      row(31, { state: 'answered', title: 'Keep the old lantern', at: ago(20), answeredBy: 'device:phone' }),
      row(32, { state: 'answered', title: 'Allow the watering script', at: ago(45), answeredBy: 'warden-00002a' }),
      row(33, { state: 'answered', title: 'Which seeds go under the window?', at: ago(90), answeredBy: 'gone-1' }),
      row(34, { state: 'dismissed', title: 'A second bench', at: ago(200) }),
    ]
  : [row(30, { state: 'answered', title: 'Spec approved', at: ago(90) })];
const ARCHIVED = [row(42, { type: 'topic', state: 'archived', title: 'Old login sweep', at: ago(300) })];

const pageOf = (rows: readonly unknown[]) => ({
  v: 1,
  entity: 'ask',
  rows,
  next: cut ? 'c1' : null,
  version: 1,
  indexedAt: ago(0),
});

/** `?item=1`: an item with every part, whose about part is long and whose "Where we are" only repeats its title, cut. */
const ITEM_TITLE = 'Where the long table of the garden party stands';
const ITEM_ACTION = {
  type: 'choice',
  options: [
    { id: 'north', label: 'On the north side', detail: 'It has shade until four.' },
    { id: 'middle', label: 'In the middle', detail: 'Everybody passes it.' },
    { id: 'wall', label: 'Along the wall', detail: 'It is out of the wind.' },
  ],
};
const ITEM = {
  id: 'A60',
  etag: 'A60.v1',
  state: 'open',
  waiting: 'owner',
  topic: 'A40',
  action: ITEM_ACTION,
  agenda: {
    title: ITEM_TITLE,
    topic: 'A40',
    premise: 'The party is on the first Saturday of May, and forty neighbours said they will come. '.repeat(12),
    whereWeAre: `${ITEM_TITLE.slice(0, 30)}...`,
    context: 'Last year the table stood in the sun, and nobody sat there before five.',
    links: {
      tasks: [],
      artifacts: [{ kind: 'plan', title: 'The plan of the garden', ref: 'https://example.com/plan' }],
    },
    rounds: [{ action: ITEM_ACTION, after: 'I draw it on the plan.' }],
  },
};

/** `?item=6`: a NOTICE a program raised, with a few lines of "What this is about" and of "Context" (`&wall=1`: a wall of text, over ten lines). */
const NOTICE_ABOUT =
  'The garden login stopped working at ten past two in the morning. The shed key it uses was changed on Tuesday, and the old one no longer opens the gate. Nothing was lost, but the watering plan waits until a new key is saved.';
const NOTICE_CONTEXT =
  'The key was changed by the neighbour who keeps the shed. The login was set up in May, and it has run every morning since then without a stop.';
const NOTICE_WALL =
  ' The plan has twelve steps, and each of them needs the gate, the tap and the old hose in turn, so none of them can start before the key works.'.repeat(
    5,
  );
const noticeScene = new URLSearchParams(location.search).get('item') === '6';
const wall = Number(new URLSearchParams(location.search).get('wall') ?? 0);
const NOTICE = {
  ...row(60, { type: 'notice', raisedBy: 'daemon', title: 'The garden login has to sign in again', from: undefined }),
  why: wall > 0 ? NOTICE_ABOUT + NOTICE_WALL.repeat(Math.ceil(wall / 20)) : NOTICE_ABOUT,
  context: wall > 0 ? NOTICE_CONTEXT + NOTICE_WALL.repeat(Math.ceil(wall / 20)) : NOTICE_CONTEXT,
  // `&need=1`: the program also says what to do ("Sign in again on Settings, then press Got it"): those words are its ask.
  ...(new URLSearchParams(location.search).get('need') === '1'
    ? {
        howToResolve:
          'Sign in again on Settings: open Logins, press Sign in beside the garden login, finish the steps in the window, and then press Got it here so the item can go.',
      }
    : {}),
  version: 1,
};

/** `?item=2`: the same item, but its yes needs a typed word (the typed-yes look: one warning edge, locked and awake). */
const RISKY_ACTION = {
  type: 'choice',
  options: [
    { id: 'allow', label: 'Overwrite the plan' },
    { id: 'deny', label: 'Keep the plan' },
  ],
  recommended: 'deny',
};
const RISKY_REQUEST = { yes: ['allow'], match: { yes: 'allow', text: 'garden-plan' } };
const RISKY = {
  ...ITEM,
  action: RISKY_ACTION,
  request: RISKY_REQUEST,
  agenda: {
    ...ITEM.agenda,
    rounds: [{ action: RISKY_ACTION, request: RISKY_REQUEST, after: 'I draw it on the plan.' }],
  },
};
/** `?item=3`: the same item as a ferret wrote it with the page of before: its long wish, what it was based on and its context all stand in "Now". */
const PAGED_ACTION = { ...ITEM_ACTION, recommended: 'wall' };
const PAGED = {
  ...ITEM,
  action: PAGED_ACTION,
  page: {
    type: 'choice',
    need: 'Pick the place for the table.',
    basis: 'Forty neighbours said they will come, and the plan has room for one long table.',
    around: '- Last year the table stood in the sun.\n- Nobody sat there before five.',
    idea: true,
    leftOut: [],
    tabs: [],
  },
  agenda: {
    ...ITEM.agenda,
    whereWeAre: 'The north side and the wall are free; the middle is not.',
    context: '',
    rounds: [{ action: PAGED_ACTION, after: 'I draw it on the plan.' }],
  },
};
/** `?item=4`: an item as a ferret writes it today: lines over the tabs, "Now", a page of its own and one of its task, and its talk under History. */
const SHOP_ACTION = {
  type: 'choice',
  options: [
    { id: 'later', label: 'Load it later', detail: 'It comes when somebody scrolls to it.' },
    { id: 'picture', label: 'Show a picture', detail: 'A press opens the real map.' },
  ],
  recommended: 'later',
  why: 'Nobody has to press twice.',
};
const SHOP_REPLY = { type: 'words', text: 'the shop page is slow, fix it' };
const SHOP = {
  ...ITEM,
  action: SHOP_ACTION,
  talk: 3,
  page: {
    type: 'choice',
    overview: [
      { label: 'You wanted', text: 'The shop page opens in two seconds on a phone' },
      { label: 'Now', text: 'Three seconds, only the map is left' },
    ],
    leftOut: [],
    tabs: [
      {
        id: 'numbers',
        title: 'The numbers',
        body: '| Part | Before | Now |\n| --- | --- | --- |\n| Pictures | 3.1 s | 0.4 s |\n| Map | 2.2 s | 2.2 s |\n| The rest | 0.7 s | 0.4 s |',
      },
      { id: 'spec', fromWork: 'spec', task: 'F12' },
    ],
  },
  agenda: {
    ...ITEM.agenda,
    title: 'What happens to the map on the shop page?',
    premise: 'The shop page opens in two seconds on a phone',
    whereWeAre:
      'Your shop page shows a map. On phones it took six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.\n\nPick what happens to the map.',
    context: '',
    links: {
      tasks: ['F12', 'F13'],
      artifacts: [{ kind: 'page', title: 'The shop page', ref: 'https://example.com/shop' }],
    },
    rounds: [
      {
        action: { type: 'got-it' },
        after: 'I look for the cause.',
        reply: { at: ago(300), by: 'host', answer: SHOP_REPLY },
      },
      { action: SHOP_ACTION, after: 'I build it and show you the new time.' },
    ],
  },
};
/** `?item=5`: the item of the owner's phone picture (A12 of the audit): three cards over the tabs, the line of its topic, three answers. */
const MAP_ACTION = {
  type: 'choice',
  options: [
    { id: 'picture', label: 'A picture', detail: 'A press on it opens the real map.' },
    { id: 'keep', label: 'Keep it', detail: 'The map stays as it is.' },
    { id: 'out', label: 'Take it out', detail: 'The page has no map.' },
  ],
  recommended: 'picture',
  why: 'Nobody has to press twice.',
};
const MAP = {
  ...SHOP,
  action: MAP_ACTION,
  page: {
    type: 'choice',
    overview: [
      {
        label: 'Context',
        text: 'Your shop page is slow on phones, and people leave before they see it.',
        more: 'the shop page is slow, fix it',
      },
      { label: 'Where we are', text: 'It opens in three seconds now, down from six. Only the map is left.' },
      { label: 'What I need from you', text: 'Pick what happens to the map.' },
    ],
    leftOut: [],
    tabs: [
      {
        id: 'costs',
        title: 'Costs',
        body: 'A picture costs one day. Keeping it costs nothing. Taking it out costs an hour.',
      },
      { id: 'todo', title: 'To do list', body: '- Make the picture\n- Test it on a phone' },
      { id: 'look', title: 'Look', body: 'The map is under the shop name, as wide as the page.' },
    ],
  },
  agenda: {
    ...SHOP.agenda,
    title: 'What happens to the map?',
    premise: '',
    context: '',
    whereWeAre:
      'Your shop page shows a map. On phones it took six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.\n\nPick what happens to the map.',
    rounds: [{ action: MAP_ACTION, after: 'I build it and show you the new time.' }],
  },
};
const SHOP_TALK = {
  entries: [
    { kind: 'answer', round: 0, at: ago(400), by: 'ferret-1', words: 'The shop page takes six seconds to open.' },
    { kind: 'reply', round: 1 },
    {
      kind: 'answer',
      round: 1,
      at: ago(120),
      by: 'ferret-1',
      words: 'The pictures are smaller now: three seconds. The map is left.',
    },
  ],
  left: 0,
  older: false,
};
const itemOf = (): typeof ITEM => {
  const which = new URLSearchParams(location.search).get('item');
  if (which === '4') return SHOP as unknown as typeof ITEM;
  if (which === '5') return MAP as unknown as typeof ITEM;
  return which === '2' ? (RISKY as unknown as typeof ITEM) : which === '3' ? (PAGED as unknown as typeof ITEM) : ITEM;
};

/** `?topic=1` (and `&panel=1`): a topic's Decisions tab and its "What changed" line, drawn by the real panel and the real shared control. */
const topicScene = params.get('topic') === '1';
/** `&long=1` adds what a reader cannot take in: twelve answers of 120 characters, three of which one is long, and a single one. */
const LONG_WORDS =
  'where the long table of the garden party stands this year, so that nobody sits in the sun before five and the wind stays off the cake';
const longAnswers = (count: number): { id: string; label: string }[] =>
  Array.from({ length: count }, (_, at) => ({ id: `o${at}`, label: `Choice ${at + 1}: ${LONG_WORDS}`.slice(0, 120) }));
const TOPIC_ROWS: {
  id: string;
  title: string;
  recommended: string;
  single?: boolean;
  options?: { id: string; label: string }[];
}[] = [
  { id: 'A71', title: 'Where shall the long table stand this year?', recommended: 'middle' },
  { id: 'A72', title: 'Paint the shed door', recommended: 'green' },
  ...(params.get('long') === '1'
    ? [
        { id: 'A73', title: 'Twelve long answers', recommended: 'o0', options: longAnswers(12) },
        {
          id: 'A74',
          title: 'Three answers, one long',
          recommended: 'yes',
          options: [
            { id: 'yes', label: 'Yes' },
            { id: 'no', label: 'No' },
            { id: 'longer', label: LONG_WORDS.slice(0, 120) },
          ],
        },
        { id: 'A75', title: 'One single answer', recommended: '', single: true },
      ]
    : []),
];
const topicAnswerFor = (route: string, id: string | undefined): unknown => {
  const refuse = (status: number): never => {
    throw Object.assign(new Error('refused'), { status, code: 'refused' });
  };
  if (route === 'GET /v1/topics/:id')
    return {
      id,
      etag: 'e1',
      state: 'open',
      topic: { title: 'The garden party', premise: 'Everybody comes.', context: '', tabs: [], pinned: [] },
      agendas: TOPIC_ROWS.map(each => ({
        id: each.id,
        title: each.title,
        state: 'open',
        waiting: 'owner',
        // The list and the item say the same kind: a card draws no answers while they differ (the round moved on).
        action: each.single === true ? 'got-it' : 'choice',
        urgency: 1,
        at: ago(30),
      })),
      updatedAt: ago(10),
    };
  const found = TOPIC_ROWS.find(each => each.id === id);
  if (route === 'GET /v1/agendas/:id' && found !== undefined)
    return {
      id: found.id,
      etag: `${found.id}.v1`,
      agenda: { title: found.title, premise: 'p', whereWeAre: 'It is open.', links: { tasks: [] } },
      action:
        found.single === true
          ? { type: 'got-it' }
          : {
              type: 'choice',
              options:
                found.options ??
                (found.id === 'A71'
                  ? [
                      { id: 'north', label: 'On the north side, where the shade lasts until four' },
                      { id: 'middle', label: 'In the middle' },
                      { id: 'wall', label: 'Along the wall' },
                    ]
                  : [
                      { id: 'green', label: 'Green' },
                      { id: 'blue', label: 'Blue' },
                    ]),
              recommended: found.recommended,
              why: 'It is cheaper.',
            },
    };
  return route === 'GET /v1/agenda/asks/:ask'
    ? { ...row(71, { type: 'agenda', title: 'Ask' }), why: 'Ask', howToResolve: 'Which?', version: 1 }
    : refuse(404);
};
const CHANGES: ChangeReads = {
  previous: async () => ({ at: '2026-12-20T23:42:00.000Z' }),
  changes: async () => ({ at: '2026-12-20T23:42:00.000Z', changes: [] }),
};

/** `&asleep=1`: the open item is put off, until it is brought back. */
let asleep = params.get('asleep') === '1';
/** The item was joined into another (`into`), stands open beside one (`beside`), or carries what two other ferrets brought (`tabs`). */
const joined = params.get('joined');
const BROUGHT = [
  { id: 'from-a5', title: '^A5 · Which light for the pond?', body: 'It is dark at the pond in the evening.' },
  {
    id: 'from-a12',
    title: '^A12 · Which chairs do we put round the long table under the old apple tre…',
    body: 'From ^A12 «Which chairs do we put round the long table under the old apple trees this year?», joined here on Dec 30, 2026, 8:00 AM by nova. It stays whole under ^A12.',
  },
];

const answerFor = (route: string, query: Record<string, string> | undefined, id: string | undefined): unknown => {
  if (topicScene) return topicAnswerFor(route, id);
  if (route === 'POST /v1/machine/agenda') {
    asleep = false;
    return { ok: true };
  }
  if (route === 'GET /v1/agenda/asks/:ask' && noticeScene) return NOTICE;
  if (route === 'GET /v1/agendas/:id' && noticeScene && id === ITEM.id)
    throw Object.assign(new Error('not an agenda'), { status: 404, code: 'not_found' });
  if (route === 'GET /v1/agenda/asks/:ask')
    return {
      ...row(60, {
        type: 'agenda',
        title: params.get('item') === '5' ? 'What happens to the map' : ITEM_TITLE,
        from: undefined,
      }),
      why: ITEM_TITLE,
      howToResolve: 'Where shall it stand this year?',
      version: 1,
      ...(joined === 'into' ? { state: 'archived' } : {}),
      ...(asleep ? { waiting: 'snoozed', snoozedUntil: new Date(NOW + 15 * 3_600_000).toISOString() } : {}),
    };
  if (route === 'GET /v1/agenda/asks/:ask/:child') return pageOf([]);
  if (route === 'GET /v1/agendas/:id' && id === ITEM.id)
    return {
      ...itemOf(),
      ...(joined === 'into' ? { state: 'archived', closedAs: 'dismissed', joinedInto: 'A3' } : {}),
      ...(joined === 'beside' ? { beside: ['A3'] } : {}),
      ...(joined === 'tabs' ? { page: { ...PAGED.page, tabs: [...PAGED.page.tabs, ...BROUGHT] } } : {}),
    };
  if (route === 'GET /v1/agendas/:id/talk') return SHOP_TALK;
  if (route === 'GET /v1/ferrets')
    return answered || notices
      ? [
          { id: 'ferret-1', name: 'nova' },
          { id: 'ferret-2', name: 'mira' },
        ]
      : [];
  // `?item=5`: the topic the item stands on is read whole, so its line ("On the topic Shop page #T2.") is drawn.
  if (route === 'GET /v1/topics/:id' && params.get('item') === '5')
    return {
      id,
      etag: 'e1',
      state: 'open',
      topic: { title: 'Shop page', premise: 'Phones open it fast.', context: '', tabs: [], pinned: [] },
      agendas: [],
      updatedAt: ago(10),
    };
  if (route === 'GET /v1/topics/:id')
    return {
      id,
      agendas:
        id === 'A40'
          ? [
              { id: 'A1', state: 'open' },
              { id: 'A5', state: 'open' },
              { id: 'A6', state: 'open', waiting: 'owner', action: 'got-it' },
              { id: 'A7', state: 'open', waiting: 'owner', action: 'got-it' },
            ]
          : answered
            ? CLOSED.map(each => ({ id: each.id, state: each.state }))
            : [],
    };
  if (route === 'GET /v1/agendas/:id') {
    const seen = (reads.get(id ?? '') ?? 0) + 1;
    reads.set(id ?? '', seen);
    // A7's writer rewrites the round after the row was drawn when ?stale=1: the tap's read no longer says what was shown.
    if (id === 'A7')
      return {
        etag: stale && seen > 1 ? 'A7.v2' : 'A7.v1',
        action: { type: 'got-it' },
      };
    return { etag: 'A6.v1', action: { type: 'got-it' } };
  }
  if (route === 'POST /v1/agendas/:id/answer') {
    if (stale) throw Object.assign(new Error('the agenda changed'), { status: 409, code: 'ask_changed' });
    return { answered: true };
  }
  if (route === 'GET /v1/tidy')
    return {
      lines: ['A41', 'A42'].map((ask, index) => ({
        id: 41 + index,
        ask,
        title:
          index === 0
            ? 'Which bed first?'
            : 'Where do the young apple trees go, and who waters them while everybody is away?',
        kind: 'joined',
        what: 'item',
        into: 'A3',
        byName: 'Mira',
        why: 'both ask which bed is watered first',
        at: '2026-12-08T10:00:00.000Z',
        until: '2027-01-07T20:00:00.000Z',
        live: params.get('joined') === 'done',
      })),
    };
  if (route === 'GET /v1/audit') return { records: [], kept: [], keptTotal: 0, unreadable: 0 };
  if (route === 'GET /v1/search')
    return {
      hits: [
        {
          kind: 'ask',
          id: 'A1',
          ferret: 'ferret-1',
          title: 'Approve the spec',
          state: 'open',
          standing: 'open',
          match: { line: 'the spec for fast file listing' },
        },
      ],
      total: 1,
      indexed: { cards: 0, asks: 1 },
    };
  if (empty) return pageOf([]);
  if (notices && query?.type !== 'topic' && query?.state === 'open')
    return pageOf(query.requests === 'only' ? [] : NOTICES);
  if (query?.type === 'topic') return pageOf(query.state === 'archived' ? ARCHIVED : TOPICS);
  if (query?.state === 'answered,dismissed') return pageOf(CLOSED);
  // Two lists, as the machine keeps them: the Requests, and the items without them.
  return pageOf(
    OPEN.filter(
      each => ((each as { readonly request?: string }).request !== undefined) === (query?.requests === 'only'),
    ),
  );
};

const client = {
  call: async (
    route: string,
    init?: { query?: Record<string, string>; params?: Record<string, string>; body?: unknown },
  ) =>
    route === 'POST /v1/agenda/notices'
      ? actOn(init?.body as Parameters<typeof actOn>[0])
      : answerFor(route, init?.query, init?.params?.id),
  conditional: async (route: string, _params: unknown, init?: { query?: Record<string, string> }) => ({
    status: 200,
    etag: `"${JSON.stringify(init?.query ?? {})}"`,
    body: answerFor(route, init?.query, undefined),
  }),
  subscribe: () => () => undefined,
};

const store = new AskStore();
const runtime = {
  client,
  store,
  names: new FerretNames(),
  answers: new AgendaAnswers(
    store,
    () => client as never,
    () => undefined,
    { backend: new MemoryAgendaOutboxBackend() },
  ),
  connection: daemonConnection({ daemonId: 'fy_daemon_scene' }),
  name: 'This machine',
  clearPort: { clientFor: () => undefined },
  refresh: () => void store.refresh('fy_daemon_scene' as never, client as never),
} as unknown as AgendaRuntime;

const wide = params.get('wide');
if (wide === 'readable' || wide === 'balanced') deviceControls().setDeviceControls({ chatWidth: wide });

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    topicScene ? (
      <RouterProvider>
        <div className="fy-main" style={params.get('panel') === '1' ? { width: 400 } : undefined}>
          <div className="fy-topic-box">
            <div className="fy-topic">
              <h1 className="fy-topic__title">The garden party</h1>
              <section className="fy-topic__panel">
                <TopicPageHost onBack={() => undefined} runtime={runtime} tab="decisions" topic="A40" />
              </section>
              <ChangesSince compare={diffBlocks} id="A40" reads={CHANGES} subject="topic:A40" version="e1" />
            </div>
          </div>
        </div>
      </RouterProvider>
    ) : params.get('item') === '1' ||
      params.get('item') === '2' ||
      params.get('item') === '3' ||
      params.get('item') === '4' ||
      params.get('item') === '5' ||
      params.get('item') === '6' ? (
      <RouterProvider>
        <div className="fy-main" style={{ height: '100vh' }}>
          <AskPage ask={ITEM.id} onBack={() => undefined} onItem={() => undefined} runtime={runtime} />
        </div>
      </RouterProvider>
    ) : (
      <RouterProvider>
        <PlacesPage onOpen={() => undefined} onOpenCard={() => undefined} runtime={runtime} />
      </RouterProvider>
    ),
  );
