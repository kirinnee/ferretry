/**
 * THE KIND THAT DRAWS A QUESTION WHOSE YES IS A RIGHT (179): which open Requests it lists (by raiser and key, never by a word), what a card
 * shows (the whole text, every tab, each button with what it reaches), and how a press goes out (the question's own version, a refusal said
 * in the daemon's words and the list read again, never a yes in focus).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount, type Mounted } from '@ferretry/app/testing';
import { rightQuestionKind, RightQuestionCard } from '../../../app/features/requests/right-question-kind.tsx';
import { fleetIn } from '../../../app/lib/agenda-fleet.ts';
import type { AskFull } from '../../../contract/index.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const at = '2026-12-28T21:00:00.000Z';
const base = {
  state: 'open',
  urgency: 2,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'f1' },
  raisedBy: 'daemon',
  at,
} as const;

const row = (id: number, over: Record<string, unknown>) => ({
  ...base,
  id: `A${id}`,
  ref: `^A${id}`,
  type: 'yesno',
  title: `Question ${id}`,
  ...over,
});

const MERGE = row(3, { raiser: 'git-accounts', request: 'own', title: 'build-bot wants to merge acme/web#12' });
const GH = row(4, {
  raiser: 'git-accounts',
  request: 'own',
  type: 'choice',
  title: 'build-bot wants to run gh pr close',
});
const SIGNED_OUT = row(5, {
  raiser: 'git-accounts',
  request: 'own',
  type: 'notice',
  title: 'GitHub @made-up needs signing in',
});
const COPIED = row(6, { raiser: 'board', request: 'own', title: 'A look-alike' });
const RESTING = row(7, {
  raiser: 'tools',
  request: 'own',
  type: 'permission',
  waiting: 'ferret',
  title: 'Resting on its ferret',
});
const TOOL = row(8, { raiser: 'tools', request: 'own', type: 'permission', title: 'build-bot wants kubectl' });

const page = (rows: readonly unknown[]) => ({
  v: 1,
  entity: 'asks',
  next: null,
  version: 1,
  indexedAt: at,
  rows,
});

const WHOLE: Record<string, unknown> = {
  A3: { ...MERGE, why: 'Merge pull request 12 into main.', version: 4, raiseKey: 'merge-press:ab12:1' },
  A4: {
    ...GH,
    why: 'In acme/web, as @made-up.',
    version: 2,
    raiseKey: 'gh-ask:ab12:1',
    options: [
      { label: 'Allow once' },
      { label: 'No' },
      { label: 'For 1 hour', description: 'Every gh pr close in acme/web for one hour.' },
    ],
  },
  A8: { ...TOOL, why: 'Install kubectl for this project.', version: 1, raiseKey: 'tools.need:p:kubectl:1' },
};

const scripted = (rows: readonly unknown[]) => {
  const calls: string[] = [];
  const client = {
    call: async (route: string, init?: { params?: Record<string, string> }) => {
      calls.push(`${route} ${init?.params?.ask ?? ''}`.trim());
      if (route === 'GET /v1/agenda/asks') return page(rows);
      if (route === 'GET /v1/agenda/asks/:ask') return WHOLE[init?.params?.ask ?? ''];
      if (route === 'GET /v1/agenda/asks/:ask/:child')
        return {
          ...page([]),
          rows: init?.params?.ask === 'A4' ? [{ tab: 'The command', body: 'gh pr close 12 --comment "done"' }] : [],
        };
      throw new Error(`unscripted ${route}`);
    },
  };
  return { client, calls };
};

describe('which questions the kind lists', () => {
  it('lists a merge, a GitHub command and a tool by raiser and key; a notice of the same raiser, a look-alike and one resting on its ferret are none', async () => {
    const { client } = scripted([MERGE, GH, SIGNED_OUT, COPIED, RESTING, TOOL]);
    const kind = rightQuestionKind('made-up', client as never, fleetIn({}));
    const cards = await kind.list();
    expect(cards.map(card => card.ask).sort()).toEqual(['A3', 'A4', 'A8']);
    for (const card of cards) {
      expect(card.pending).toBe(true);
      expect(card.key).toBe(card.ask as string);
    }
    // The version of the words the card shows is on the card: a rewritten question is a new card.
    expect(cards.find(card => card.ask === 'A3')?.version).toBe('4');
  });

  it('lists nothing while no such question waits', async () => {
    const kind = rightQuestionKind('made-up', scripted([SIGNED_OUT, COPIED]).client as never, fleetIn({}));
    expect(await kind.list()).toEqual([]);
  });
});

describe('the card', () => {
  const give = async () => 'sent';

  it('shows the whole text, every tab, and each button with how far it reaches; no button is focused', async () => {
    const ask = WHOLE.A4 as AskFull;
    mounted = await mount(
      <RightQuestionCard
        ask={ask}
        give={give}
        onDone={() => undefined}
        onRefresh={() => undefined}
        tabs={[{ name: 'The command', body: 'gh pr close 12 --comment "done"' }]}
      />,
    );
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('In acme/web, as @made-up.');
    expect(text).toContain('gh pr close 12 --comment "done"');
    const labels = [...mounted.container.querySelectorAll('[data-right-question-answer]')].map(each =>
      each.getAttribute('data-right-question-answer'),
    );
    expect(labels).toEqual(['Allow once', 'No', 'For 1 hour']);
    expect(mounted.container.querySelector('[data-right-question-reach]')?.textContent).toBe(
      'Every gh pr close in acme/web for one hour.',
    );
    expect(mounted.container.contains(document.activeElement) && document.activeElement?.tagName === 'BUTTON').toBe(
      false,
    );
  });

  it('a press goes out under the version the card showed, and the card is done when it was taken', async () => {
    const sent: unknown[] = [];
    let done = 0;
    mounted = await mount(
      <RightQuestionCard
        ask={WHOLE.A3 as AskFull}
        give={async (_ask, body) => void sent.push(body)}
        onDone={() => (done += 1)}
        onRefresh={() => undefined}
        tabs={[]}
      />,
    );
    const yes = mounted.container.querySelector<HTMLButtonElement>('[data-right-question-answer="Yes"]');
    await interact(() => yes?.click());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: 'resolve', id: 'A3', askVersion: 4 });
    expect(done).toBe(1);
  });

  it('a refusal is said in the daemon’s words, the list is read again, and the card is not done', async () => {
    let done = 0;
    let refreshed = 0;
    mounted = await mount(
      <RightQuestionCard
        ask={WHOLE.A3 as AskFull}
        give={async () => {
          throw new Error('Only a paired device may say yes to this.');
        }}
        onDone={() => (done += 1)}
        onRefresh={() => (refreshed += 1)}
        tabs={[]}
      />,
    );
    await interact(() =>
      mounted?.container.querySelector<HTMLButtonElement>('[data-right-question-answer="Yes"]')?.click(),
    );
    expect(mounted.container.querySelector('[data-right-question-notice]')?.textContent).toBe(
      'Only a paired device may say yes to this.',
    );
    expect(done).toBe(0);
    expect(refreshed).toBe(1);
  });
});
