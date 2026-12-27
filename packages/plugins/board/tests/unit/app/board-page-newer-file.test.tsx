/**
 * A board file another version of Ferretry wrote: the REAL `BoardPage` over a daemon that refuses with the daemon's words
 * says them, not "could not be read". Any other refusal keeps the old line.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { fakeEnvironment, fakePort, kanbanMemory, servedBoard } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const drawRefused = async (said: string): Promise<HTMLElement> => {
  let asked = 0;
  // A machine that cannot say its projects, to a page that knows none of its lanes, has nothing to read: the page fails.
  const store = new DaemonBoardStore(
    fakePort({
      ...servedBoard(async () => {
        throw new Error('the lanes are never read');
      }),
      projects: async () => {
        asked += 1;
        throw Object.assign(new Error(said), { status: 503, code: 'unavailable' });
      },
    }),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardPage
      viewMemory={kanbanMemory()}
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={Date.parse('2026-08-01T12:00:00.000Z')}
      onNavigate={() => undefined}
      onSearch={() => undefined}
      phone={false}
      search=""
      store={store}
    />,
  );
  await settleUntil(() => asked > 0, 'the first read', interact);
  const root = view.container;
  await settleUntil(() => root.querySelector('[role="alert"]') !== null, 'the refusal', interact);
  return root;
};

describe('a board the daemon refused', () => {
  it('says the file was changed by another version, once, and does not say "could not be read"', async () => {
    const root = await drawRefused(NEWER_FILE_WORDS);
    const alerts = [...root.querySelectorAll('[role="alert"]')].map(node => node.textContent ?? '');
    expect(alerts.join(' ')).toContain(NEWER_FILE_WORDS);
    expect(alerts.join(' ')).not.toContain('could not be read');
    expect((root.textContent ?? '').split(NEWER_FILE_WORDS)).toHaveLength(2);
  });

  it('keeps the old line for any other refusal', async () => {
    const root = await drawRefused('the board cannot be reached right now');
    expect(root.textContent).toContain('The board could not be read');
    expect(root.textContent).not.toContain(NEWER_FILE_WORDS);
  });
});
