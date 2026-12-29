/**
 * THE FIRST TAB OF AN ITEM, DRAWN from what the daemon answers: an item from before the rule of 90 words stands there whole, and what a person
 * ALLOWS has what it rests on at its button, never in the tab "More". The answers are written down here and read by the contract's own
 * schemas; that the daemon answers in this shape is held in `core/asks/tests/integration/daemon/short-first-tab.test.ts`. Made-up words only.
 */
import { afterEach, expect, test } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import {
  type AgendaRead,
  AgendaActionSchema,
  AgendaBodySchema,
  AgendaRoundSchema,
  ItemPageSchema,
} from '@ferretry/core-asks/contract/v2';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { mountShell, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const CONTEXT = 'Your garden page shows a map of the beds. On phones it takes six seconds to open, and you wanted two.';
const ABOUT = 'You wanted the garden page to open fast on every phone.';
const NEED = 'Shall the map go away?';
const BASIS = 'The page was opened ten times on an old phone.';
const WHERE = 'Smaller pictures brought it to three seconds, so only the map is left.';
const PREMISE = 'The ferret wants to open the garden shed for one hour.';

const MAP = AgendaActionSchema.parse({
  type: 'choice',
  options: [
    { id: 'take-it-away', label: 'Take it away' },
    { id: 'keep-it', label: 'Keep it' },
  ],
  recommended: 'take-it-away',
  why: 'Nobody opens it on a phone.',
});
const SHED = AgendaActionSchema.parse({
  type: 'choice',
  options: [
    { id: 'allow', label: 'Allow once' },
    { id: 'deny', label: 'Deny' },
  ],
  recommended: 'deny',
  why: 'Deny is the safe side.',
});

const Stored = AgendaBodySchema.extend({ rounds: AgendaRoundSchema.array() });
const links = { tasks: [], artifacts: [] };
const pageOf = (around: string, need = NEED): NonNullable<AgendaRead['page']> =>
  ItemPageSchema.parse({
    ...{ v: 1, type: 'choice', need, basis: BASIS, around },
    ...{ leftOut: ['tabs'], tabs: [], ticks: { round: 1, done: {} } },
  });

/** What `GET /v1/agendas/A1` answers for a ferret's plain question. */
const question = (around = CONTEXT): AgendaRead => ({
  ...{ id: 'A1' as AgendaRead['id'], etag: 'A1.v1', state: 'open', waiting: 'owner', lead: 'f-lead' },
  topic: 'A1' as AgendaRead['id'],
  agenda: Stored.parse({
    ...{ title: 'The map of the garden', topic: 'A1', premise: ABOUT, whereWeAre: WHERE, links },
    context: `**What I need from you:** ${NEED}\n\n**Based on:** ${BASIS}\n\n**Context:** ${around}`,
    rounds: [{ action: MAP, after: 'The page opens in two seconds the same evening.' }],
  }),
  page: pageOf(around),
  action: MAP,
});

/** What it answers for a Request a part of the machine raised: the words of the part, and no page of an item. */
const REQUEST: AgendaRead = {
  ...{ id: 'A2' as AgendaRead['id'], etag: 'A2.v1', state: 'open', waiting: 'owner' },
  topic: 'A2' as AgendaRead['id'],
  agenda: Stored.parse({
    ...{ title: 'May it open the shed?', topic: 'A2', premise: PREMISE, whereWeAre: PREMISE, links },
    ...{ context: '', rounds: [{ action: SHED, after: 'The ferret carries on, or parks.' }] },
  }),
  action: SHED,
  request: {
    ...{ place: 'request', expiresAt: '2026-12-18T12:10:00.000Z', pushUntil: '2026-12-18T12:10:00.000Z' },
    ...{ default: 'deny', problemKey: 'shed', cause: 'unknown-device', yes: ['allow'], waiting: ['f-lead'] },
  },
};

const draw = async (read: AgendaRead, over: Parameters<typeof full>[1] = {}): Promise<HTMLElement> => {
  const machine = askWorld();
  const title = read.agenda.title;
  machine.daemon.asks[read.id] = full(Number(read.id.slice(1)), { type: 'agenda', title, ...over });
  machine.daemon.agendas[read.id] = read;
  mounted = await mountShell(<AskPage ask={read.id} onBack={() => undefined} runtime={tableOf(machine).runtime} />);
  return mounted.container as HTMLElement;
};
/** Whether `words` stand on the page above the answers, and in no tab that is not open. */
const readBeforeTheButton = (root: HTMLElement, words: string): boolean => {
  const holder = [...root.querySelectorAll<HTMLElement>('[data-ask-part]')].find(each =>
    each.textContent?.includes(words),
  );
  const answers = root.querySelector('.fy-ask-page__answers');
  if (holder === undefined || answers === null || holder.closest('[hidden]') !== null) return false;
  return Boolean(answers.compareDocumentPosition(holder) & Node.DOCUMENT_POSITION_PRECEDING);
};

test('an item from before the rule stands whole on the first tab, however long it is', async () => {
  const around = `${CONTEXT} ${'The beds by the wall get no water after noon. '.repeat(12).trim()}`;
  expect([around, ABOUT, WHERE, NEED].join(' ').split(' ').length).toBeGreaterThan(140);
  const root = await draw(question(around));
  const first = root.querySelector('[data-item-pane="item:now"]') as HTMLElement;
  expect(first.hidden).toBe(false);
  // What the item wanted may stand in the line over the tabs; what the line cannot hold stands whole in "Now". The rest stands in "Now" whole.
  for (const [name, words] of Object.entries({ around, about: ABOUT, where: WHERE, need: NEED })) {
    const holder = name === 'about' ? root : first;
    expect({ name, drawn: holder.textContent?.includes(words) }).toEqual({ name, drawn: true });
  }
});

test('of a plain question "Based on" stands in "Now" with the rest, and there is no tab "More"', async () => {
  const root = await draw(question());
  expect(root.querySelector('[data-item-pane="item:now"]')?.textContent).toContain(BASIS);
  expect(root.querySelector('[data-item-pane="item:more"]')).toBeNull();
});

test('what a press ALLOWS is read at its button, and there is no tab "More" to look for it in', async () => {
  const over = { raisedBy: 'daemon', raiser: 'logins' } as const;
  const alone = await draw(REQUEST, over);
  expect(readBeforeTheButton(alone, PREMISE)).toBe(true);
  expect(alone.querySelector('[data-item-pane="item:more"]')).toBeNull();
  await mounted?.unmount();

  // The same question with a "Based on" of its own.
  const rests = await draw({ ...REQUEST, page: pageOf(CONTEXT, 'May it?') }, over);
  expect(readBeforeTheButton(rests, BASIS)).toBe(true);
  expect(rests.querySelector('[data-item-pane="item:more"]')).toBeNull();
});
