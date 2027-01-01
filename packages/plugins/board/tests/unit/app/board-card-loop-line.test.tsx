import { afterEach, describe, expect, it } from 'bun:test';
import { type BoardTaskEnv, KanbanView } from '../../../app/views/board-views.tsx';
import type { BoardModel } from '../../../app/lib/board-model.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { taskPlaces } from '../../../app/lib/board-view.ts';
import { type Mounted, mount } from '@ferretry/app/testing';
import { boardModelOf, boardTask } from './board-support.ts';

const NOW = Date.parse('2026-08-01T10:04:00.000Z');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const envOf = (model: BoardModel): BoardTaskEnv => ({
  names: ferretNamer(new Map()),
  now: NOW,
  showMachine: false,
  hrefFor: entry => `/d/laptop/board/${entry.task.id}`,
  onNavigate: () => undefined,
  places: taskPlaces(model),
});

describe('the line of a card that went back', () => {
  it('says who and why, whole, and a card that did not has none', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing', wentBack: 'Moved back by Nova: the wrong folder' }),
      boardTask('F2', { laneId: 'doing', lane: 'doing' }),
    ]);
    view = await mount(
      <KanbanView env={envOf(model)} hideClosed={false} model={model} projectName={() => 'ferretry'} />,
    );
    const line = (task: string): string | undefined =>
      view?.container.querySelector<HTMLElement>(`[data-task="${task}"] [data-went-back]`)?.textContent ?? undefined;
    expect(line('F1')).toBe('Moved back by Nova: the wrong folder');
    expect(line('F2')).toBeUndefined();
  });
});

describe('the title of a card', () => {
  it('is its words, without the marks they were typed with', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing', title: 'Water the **roses** in `beds.md`' }),
    ]);
    view = await mount(
      <KanbanView env={envOf(model)} hideClosed={false} model={model} projectName={() => 'ferretry'} />,
    );
    expect(view.container.querySelector('.fy-board-card__title')?.textContent).toBe('Water the roses in beds.md');
  });
});

describe('the line "now" of a card', () => {
  it('has a row of its own with the words, and a card with no loop has none', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing', loopNow: 'Round 2 of 6. Nova reviews' }),
      boardTask('F2', { laneId: 'doing', lane: 'doing' }),
    ]);
    view = await mount(
      <KanbanView env={envOf(model)} hideClosed={false} model={model} projectName={() => 'ferretry'} />,
    );
    const line = (task: string): string | undefined =>
      view?.container.querySelector<HTMLElement>(`[data-task="${task}"] .fy-board-card__now`)?.textContent ?? undefined;
    expect(line('F1')).toBe('Round 2 of 6. Nova reviews');
    expect(line('F2')).toBeUndefined();
    // a row of its own: not inside the meta line that clips whole items away
    const node = view.container.querySelector<HTMLElement>('[data-task="F1"] .fy-board-card__now');
    expect(node?.closest('.fy-board-card__meta')).toBeNull();
  });
});
