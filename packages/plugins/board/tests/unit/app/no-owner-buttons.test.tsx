import { afterEach, describe, expect, it } from 'bun:test';
import { mount, type Mounted } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { NO_BOARD_FILTERS } from '../../../app/lib/board-model.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { taskPlaces } from '../../../app/lib/board-view.ts';
import { TableView } from '../../../app/views/board-table.tsx';
import { type BoardTaskEnv, DependenciesView, KanbanView, TreeView } from '../../../app/views/board-views.tsx';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardModelOf, boardTask, fakeEnvironment, fakePort, flush, laneSetFor, laptop } from './board-support.ts';

/**
 * A CARD HAS NO OWNER BUTTONS; THE AGENDA ASKS (owner rule, !A707). The board list, the card tile and the card page
 * draw no Done / Not good / Send back / Reopen / Accept / Try it control for a card in ANY lane — the To test and
 * Merged lanes included. The agenda keeps its answer buttons (its own tests).
 */

const NOW = Date.parse('2026-08-01T10:04:00.000Z');

/** The words of an owner answer. A card control whose name matches one of them is an owner button. */
const OWNER_ACTION =
  /\b(done|not good|send back|reopen|accept|try it|good|looks good|approve|ok to build|close|drop|block|reject|verdict)\b/iu;

const laneIds = laneSetFor().lanes.map(lane => lane.id);
const cards = laneIds.map(laneId =>
  boardTask(`F${laneIds.indexOf(laneId) + 1}`, { laneId, title: `Card in ${laneId}` }),
);

const controlName = (control: Element): string =>
  [control.textContent, control.getAttribute('aria-label'), control.getAttribute('title')].join(' ');

/** Every button-like thing the person can press, whose name reads as an owner answer. */
const ownerButtons = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"], [data-verdict]')]
    .filter(control => control.matches('[data-verdict]') || OWNER_ACTION.test(controlName(control)))
    .map(control => controlName(control).trim());

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const envOf = (model: Awaited<ReturnType<typeof boardModelOf>>): BoardTaskEnv => ({
  names: ferretNamer(new Map()),
  now: NOW,
  showMachine: false,
  hrefFor: entry => `/d/laptop/board/${entry.task.id}`,
  onNavigate: () => undefined,
  places: taskPlaces(model),
});

describe('a card shows no owner buttons', () => {
  it('has a card in every lane of the set, the To test and Merged lanes among them', () => {
    expect(laneIds).toEqual(expect.arrayContaining(['merged', 'released', 'tested', 'closed']));
    expect(cards.length).toBe(laneIds.length);
  });

  it('the Kanban board draws none for a card in any lane', async () => {
    const model = await boardModelOf(cards);
    view = await mount(
      <KanbanView env={envOf(model)} hideClosed={false} model={model} projectName={() => 'ferretry'} />,
    );
    expect(view.container.querySelectorAll('.fy-board-card').length).toBe(cards.length);
    expect(ownerButtons(view.container)).toEqual([]);
  });

  it('the summary list draws none, including the To test and Merged sections', async () => {
    const model = await boardModelOf(cards);
    view = await mount(<TableView env={envOf(model)} model={model} onWindow={() => undefined} window="7d" />);
    expect(view.container.textContent).toContain('To test');
    expect(ownerButtons(view.container)).toEqual([]);
  });

  it('the tree and dependency views draw none', async () => {
    const model = await boardModelOf(cards);
    view = await mount(<TreeView env={envOf(model)} model={model} />);
    expect(ownerButtons(view.container)).toEqual([]);
    await view.unmount();
    const linked = await boardModelOf(
      cards.map(card => ({ ...card, blockedBy: [] })),
      { ...NO_BOARD_FILTERS },
    );
    view = await mount(<DependenciesView env={envOf(linked)} model={linked} />);
    expect(ownerButtons(view.container)).toEqual([]);
  });

  it('the card page draws none for a card in any lane', async () => {
    for (const card of cards) {
      const store = new DaemonBoardStore(
        fakePort({ card: async () => ({ card, laneSet: laneSetFor() }) }),
        fakeEnvironment(),
      );
      view = await mount(
        <BoardDetail
          machine={{ connection: laptop, name: 'Laptop' }}
          names={ferretNamer(new Map())}
          now={NOW}
          onClose={() => undefined}
          onNavigate={() => undefined}
          phone
          projectName={id => id}
          siblings={[]}
          store={store}
          taskId={card.id}
        />,
      );
      await flush();
      // The page really drew this card (not a loading or missing state) before it is checked for buttons.
      expect(view.container.querySelector('.fy-board-detail__title')?.textContent).toContain(`Card in ${card.laneId}`);
      expect(ownerButtons(view.container)).toEqual([]);
      await view.unmount();
      view = null;
    }
  });

  it('the check itself sees an owner button when one is drawn', async () => {
    view = await mount(
      <div>
        <button type="button">Done</button>
        <button aria-label="Send back: Not good" type="button">
          x
        </button>
        <button type="button">Copy link</button>
      </div>,
    );
    expect(ownerButtons(view.container)).toEqual(['Done', 'x Send back: Not good']);
  });
});
