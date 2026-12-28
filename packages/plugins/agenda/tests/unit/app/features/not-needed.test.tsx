/**
 * NOT NEEDED CLOSES AT THE PRESS (owner, 27 Dec 2026: "not needed == dismissed"), and one line over whatever comes next says so, with an Undo that
 * leaves no trace with the ferret: on the item's page, in Answer quickly, and back in the chat.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  forgetPageLines,
  installManualClock,
  interact,
  type Mounted,
  PageLines,
  pageSays,
} from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { WaitingAnswers } from '../../../../app/features/places/waiting-answers.tsx';
import { peekKept } from '../../../../app/hooks/use-kept.ts';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { TOO_LATE } from '../../../../app/lib/ask-answers.ts';
import { notNeededBody } from '../../../../app/lib/ask-answer.ts';
import { postNotNeeded, UNDO_MS } from '../../../../app/lib/not-needed.ts';
import { pageLines } from '../../../../app/shell.ts';
import { type AgendaTable, click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
/** The page's lines live as long as the page: one that another file said is no line of these rows. */
const forgetSaid = (): void => {
  forgetPageLines();
  answeredNotice.clear();
};
beforeEach(forgetSaid);
afterEach(async () => {
  forgetSaid();
  await mounted?.unmount();
  mounted = null;
});

const tableWith = (...asks: ReturnType<typeof full>[]): AgendaTable => {
  const world = askWorld();
  for (const each of asks) world.daemon.asks[each.id] = each;
  return tableOf(world);
};
const posts = (table: AgendaTable) =>
  table.world.daemon.asked.filter(each => each.route.startsWith('POST ')).map(each => each.body);
const letGo = async (table: AgendaTable): Promise<void> => {
  await interact(() => table.runtime.answers.outbox.sendHeld());
  await spin();
};
const notNeeded = async (root: ParentNode): Promise<void> => {
  await click(root, '[data-ask-more]');
  await click(document.body, { text: 'Not needed' });
  await spin();
};
const undo = async (): Promise<void> => {
  await click(document.body, '[data-page-line-press]');
  await spin();
};
const reply = (n: number, over: Parameters<typeof full>[1] = {}) => full(n, { type: 'reply', ...over });

/** One item's page beside the page's own lines, as the frame draws them; Back takes the page away, as a real step would. */
const openItem = async (table: AgendaTable): Promise<{ root: HTMLElement; left: () => number }> => {
  let left = 0;
  mounted = await mountShell(
    <>
      <PageLines />
      <WaitingAnswers runtime={table.runtime} />
      <AskPage ask="A1" onBack={() => (left += 1)} runtime={table.runtime} />
    </>,
  );
  await spin();
  return { root: mounted.container, left: () => left };
};

describe('on the item’s page', () => {
  it('closes at the press, leaves, and says one line with Undo; the machine hears it when the page is left', async () => {
    const table = tableWith(reply(1));
    const { root, left } = await openItem(table);
    await notNeeded(root);
    expect(left()).toBe(1);
    expect(pageSays()).toEqual(['Closed as not needed.']);
    // At the foot of the item that is open: nothing lies over the arrows of its head.
    expect(root.querySelector('[data-page-strip] [data-page-line-press]')?.textContent).toBe('Undo');
    expect(document.querySelector('[data-page-lines] [data-page-line-press]')).toBeNull();
    // One line, not two: "Answered" is not said beside it.
    expect(answeredNotice.snapshot()).toBeNull();
    expect(posts(table)).toEqual([]);
    await letGo(table);
    expect(posts(table)).toEqual([{ action: 'dismiss', id: 'A1', askVersion: 1 }]);
    // An Undo that can no longer be one is not left standing.
    expect(pageSays()).toEqual([]);
  });

  it('Undo brings the item back with the words that were typed, and nothing was ever sent', async () => {
    const table = tableWith(reply(1));
    const { root } = await openItem(table);
    await typeInto(root.querySelector('textarea') as HTMLTextAreaElement, 'the roof first');
    await notNeeded(root);
    await undo();
    expect(pageSays()).toEqual(['Undone. It is back in your list.']);
    expect(root.querySelector('textarea')?.value).toBe('the roof first');
    expect(peekKept(table.runtime.store, `${table.runtime.connection.daemonId}/A1/words`)).toBe('the roof first');
    expect(root.querySelector('[data-ask-sent], [data-ask-away]')).toBeNull();
    await letGo(table);
    expect(posts(table)).toEqual([]);
    // It can be closed again.
    await notNeeded(root);
    await letGo(table);
    expect(posts(table)).toEqual([{ action: 'dismiss', id: 'A1', note: 'the roof first', askVersion: 1 }]);
  });

  it('the line leaves by itself after some seconds, and what waits for an Undo is not called an answer that cannot leave', async () => {
    const clock = installManualClock();
    try {
      const table = tableWith(reply(1));
      const { root } = await openItem(table);
      await notNeeded(root);
      await interact(() => clock.advance(UNDO_MS - 1));
      expect(pageSays()).toHaveLength(1);
      expect(root.querySelector('[data-waiting-answers]')).toBeNull();
      await interact(() => clock.advance(1));
      expect(pageSays()).toEqual([]);
    } finally {
      clock.restore();
    }
  });
});

describe('what came of it', () => {
  const post = (table: AgendaTable) =>
    interact(() => postNotNeeded(table.runtime, row(1), notNeededBody({ ...row(1), version: 1 })));

  it('says the machine’s refusal, and that nobody knows, in the place of the line', async () => {
    for (const [answer, words] of [
      [
        { status: 403, code: 'forbidden', message: 'Not from here.' },
        'Your answer to “Ask 1” was not taken. Not from here.',
      ],
      [
        { status: 409, code: 'outcome_unknown', message: 'unknown' },
        'Not sure your answer to “Ask 1” arrived. Look at it before you try again.',
      ],
    ] as const) {
      const table = tableWith(reply(1));
      table.world.daemon.answer = answer;
      await post(table);
      await letGo(table);
      expect(pageSays('refused')).toEqual([words]);
      forgetPageLines();
    }
  });

  it('one line: an item closed right after another takes the line, and each is closed', async () => {
    const table = tableWith(reply(1), reply(2));
    await post(table);
    await interact(() => postNotNeeded(table.runtime, row(2), notNeededBody({ ...row(2), version: 1 })));
    expect(pageLines.read().map(line => line.act)).toEqual(['agenda-not-needed:A2']);
    await letGo(table);
    expect(posts(table)).toHaveLength(2);
  });

  it('an Undo that comes too late says so', async () => {
    const table = tableWith(reply(1));
    await post(table);
    const press = pageLines.read()[0]?.press;
    table.runtime.answers.outbox.takeBack = async () => false;
    await interact(() => press?.run());
    await spin();
    expect(pageSays('refused')).toEqual([`Could not undo “Ask 1”: ${TOO_LATE}`]);
  });

  it('where this device keeps nothing it is sent at once and offers no Undo', async () => {
    const table = tableWith(reply(1));
    table.runtime.answers.post = async () => ({ kept: false, outcome: Promise.resolve('sent') });
    await post(table);
    await spin();
    expect(pageLines.read().map(line => [line.says, line.press])).toEqual([['Closed as not needed.', undefined]]);
  });
});

describe('in Answer quickly', () => {
  it('the next card comes with no line of the deck’s own, and an Undo brings the closed one again at the end', async () => {
    const table = tableWith(reply(1), reply(2));
    const timers: (() => void)[] = [];
    const after = (_ms: number, fire: () => void) => {
      timers.push(fire);
      return () => undefined;
    };
    const rows = [row(1), row(2)];
    mounted = await mountShell(
      <>
        <PageLines />
        <Deck after={after} onClose={() => {}} place="Inbox" rows={rows} runtime={table.runtime} start={rows} />
      </>,
    );
    const { container: root } = mounted;
    /** A new card takes no press for half a second. */
    const settle = async (): Promise<void> => {
      await spin(20);
      await interact(() => {
        for (const fire of timers.splice(0)) fire();
      });
    };
    await settle();
    const now = () => root.querySelector('[data-ask-page]')?.getAttribute('data-ask');
    await notNeeded(root);
    await settle();
    expect(now()).toBe('A2');
    expect(root.textContent).not.toContain('Answered');
    await undo();
    expect(root.textContent).toContain('It is back. It comes again at the end.');
    await settle();
    await click(root, '[data-ask-more]');
    await click(document.body, { text: 'Skip' });
    await spin(20);
    expect(now()).toBe('A1');
    expect(posts(table)).toEqual([]);
  });
});
