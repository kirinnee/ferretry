import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskView } from '../../../contract/index.ts';
import { sitrepLines } from '../../../daemon/lib/board/sitrep-lines.ts';

const NOW = '2026-10-22T12:00:00.000Z';
const view = (id: string, over: Record<string, unknown> = {}): TaskView =>
  ({ id, title: `Task ${id}`, laneId: 'doing', links: { prs: [] }, history: [], ...over }) as unknown as TaskView;

describe('sitrepLines', () => {
  it('should be one line per held task: what it does now, its lane and its pull request', () => {
    // Arrange
    const pr = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open', draft: false, checks: 'passing' };
    const held = [
      view('F1', {
        progress: { now: 'writes the tests' },
        links: { prs: [{ ...pr, createdAt: null, mergedAt: null }] },
      }),
      view('F2'),
    ];

    // Act
    const lines = sitrepLines('me', held);

    // Assert
    should(lines).have.length(2);
    should(lines[0]).containEql({ kind: 'card', text: 'Task F1: writes the tests', ref: '&F1' });
    should(lines[0]).have.property('pr').which.containEql({ number: 7, state: 'open' });
    should(lines[1]).containEql({ text: 'Task F2', ref: '&F2' });
    should(lines[1]).not.have.property('pr');
  });

  it('should add its own newest note at the end, and say nothing for a ferret that holds no task', () => {
    // Arrange
    const note = {
      seq: 1,
      at: NOW,
      actor: { kind: 'ferret', name: 'Me', ferret: 'me' },
      type: 'note',
      text: 'halfway',
    };

    // Act / Assert
    should(sitrepLines('me', [view('F1', { history: [note] })]).at(-1)).deepEqual({
      kind: 'note',
      text: 'halfway',
      at: NOW,
    });
    should(sitrepLines('me', [])).deepEqual([]);
  });
});
