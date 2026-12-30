/**
 * THE WAYS BESIDE A PROGRAM'S NOTICE, drawn by the item's real page: an item raised by Logins (its raiser is the plugin's own, a ferret cannot write it)
 * holds one quiet link per page of Settings it speaks of, built from the route of THIS computer; the same words raised by a ferret, and a Logins item
 * that speaks of no page, hold none. The words themselves stay plain.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import {
  type AgendaRead,
  AgendaActionSchema,
  AgendaBodySchema,
  AgendaRoundSchema,
  signInProblemKey,
} from '@ferretry/core-asks/contract/v2';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { waysOf } from '../../../../app/features/agenda/ask-renderers.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const WORDS = 'Plain words of a line the program raised.';

const drawn = async (over: Record<string, unknown>) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'notice',
    title: 'A line of Logins',
    why: 'Nothing to do.',
    context: WORDS,
    raisedBy: 'daemon',
    raiser: 'logins',
    ...over,
  } as never);
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />);
  await spin(20);
  return mounted.container;
};

const waysIn = (root: ParentNode): readonly string[] =>
  [...root.querySelectorAll<HTMLAnchorElement>('[data-notice-way]')].map(
    a =>
      `${a.dataset.noticeWay ?? ''} ${a.textContent ?? ''} ${a.getAttribute('href')?.replace(/^\/d\/[^/]+/u, '') ?? ''}`,
  );

/** Whether the way stands before the answers ("Got it") in the page, with nothing of the item between them but the answers' own box. */
const overTheAnswers = (root: ParentNode): boolean => {
  const way = root.querySelector('[data-notice-ways]');
  const answers =
    root.querySelector('.fy-ask-page__answers') ??
    [...root.querySelectorAll('button')].find(each => /got it/i.test(each.textContent ?? '')) ??
    null;
  return (
    way !== null && answers !== null && Boolean(way.compareDocumentPosition(answers) & Node.DOCUMENT_POSITION_FOLLOWING)
  );
};

const GOT_IT = AgendaActionSchema.parse({ type: 'got-it' });
const Stored = AgendaBodySchema.extend({ rounds: AgendaRoundSchema.array() });
/** The Request Logins raises for the sign-ins that end soon, as the daemon answers a read of it (only the problem key tells it apart). */
const requestRead = (problemKey: string): AgendaRead => ({
  ...{ id: 'A2' as AgendaRead['id'], etag: 'A2.v1', state: 'open', waiting: 'owner' },
  topic: 'A2' as AgendaRead['id'],
  agenda: Stored.parse({
    ...{
      title: 'A sign-in ends soon',
      topic: 'A2',
      premise: 'Two sign-ins end soon.',
      whereWeAre: 'Two sign-ins end soon.',
    },
    ...{
      links: { tasks: [], artifacts: [] },
      context: '- home: ends about 9:10 AM. Open this sign-in in Settings › Logins.',
    },
    rounds: [{ action: GOT_IT, after: 'Once each sign-in is renewed this request closes by itself.' }],
  }),
  action: GOT_IT,
  request: {
    ...{ place: 'request', expiresAt: '2026-12-18T12:10:00.000Z', pushUntil: '2026-12-18T12:10:00.000Z' },
    ...{ default: 'park', problemKey, cause: 'other', yes: [], waiting: [] },
  },
});

const drawnRequest = async (problemKey: string) => {
  const world = askWorld();
  const read = requestRead(problemKey);
  world.daemon.asks.A2 = full(2, {
    type: 'agenda',
    title: read.agenda.title,
    raisedBy: 'daemon',
    raiser: 'logins',
    raiseKey: undefined,
  } as never);
  world.daemon.agendas.A2 = read;
  mounted = await mountShell(<AskPage ask="A2" onBack={() => {}} runtime={tableOf(world).runtime} />);
  await spin(20);
  return mounted.container;
};

describe('the ways beside an item of Logins', () => {
  it('holds the Logins page for the Request about sign-ins that end soon: its problem key says which it is, and it has no raise key', async () => {
    expect(waysIn(await drawnRequest(signInProblemKey('renewals', 'machine')))).toEqual([
      'logins Open Settings › Logins /settings/logins/logins',
    ]);
  });

  it('stands right over the answers in the Request', async () => {
    expect(overTheAnswers(await drawnRequest(signInProblemKey('renewals', 'machine')))).toBe(true);
  });

  it('holds none for another Request of Logins that has no raise key either', async () => {
    expect(waysIn(await drawnRequest(signInProblemKey('renewals', 'elsewhere')))).toEqual([]);
  });

  it('holds none for a Logins item that names no page, whatever its key (the old line about moves has none left)', async () => {
    expect(waysIn(await drawn({ raiseKey: 'logins.ended:claude-4:3' }))).toEqual([]);
    await mounted?.unmount();
    expect(waysIn(await drawn({ raiseKey: 'logins.moves-allowed' }))).toEqual([]);
  });
});

describe('who decides the ways', () => {
  it('is the raiser and the key, never the words', () => {
    expect(waysOf({ raiser: 'logins', raisedBy: 'daemon', raiseKey: 'logins.moves-allowed' })).toEqual([]);
    expect(waysOf({ raiser: 'logins', raisedBy: 'agent', raiseKey: 'logins.moves-allowed' })).toEqual([]);
    const ahead = { raiser: 'logins', raisedBy: 'daemon', raiseKey: null };
    expect(waysOf({ ...ahead, problemKey: signInProblemKey('renewals', 'machine') })).toEqual(['logins']);
    expect(waysOf(ahead)).toEqual([]);
    expect(waysOf({ ...ahead, problemKey: 'shed' })).toEqual([]);
    expect(waysOf({})).toEqual([]);
  });
});
