/**
 * The board page of a machine that is away: the REAL `BoardPage` draws the tasks the device kept, says how
 * old they are and that the machine did not answer, and nothing on it writes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { staleMarkGrace } from '@ferretry/app/ui';
import { interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { boardTask, COUNTS, deferred, fakeEnvironment, fakePort, kanbanMemory, PROJECT } from './board-support.ts';

let view: Mounted | null = null;
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T12:00:00.000Z');
const savedAt = NOW - 3_600_000;

const CASES = [false, true].flatMap(phone => [true, false].map(named => ({ phone, named })));
for (const { phone, named } of CASES)
  describe(`the board of a machine that is away (${phone ? 'phone' : 'desktop'}, ${named ? 'its names kept' : 'no name kept'})`, () => {
    it('shows the kept tasks at once, their age and why, and sends nothing', async () => {
      const silent = deferred<never>();
      let writes = 0;
      const store = new DaemonBoardStore(
        fakePort({
          projects: async () => await silent.promise,
          version: async () => await silent.promise,
          counts: async () => await silent.promise,
          find: async () => await silent.promise,
          peekProjectNames: async () => (named ? [{ id: PROJECT as never, name: 'atlas' }] : []),
          peekCounts: async () => ({
            body: {
              counts: { ...COUNTS, closedHidden: 7 },
              lanes: { [PROJECT]: { doing: 1 } },
              version: 1,
              quarantined: [],
            },
            savedAt,
          }),
          peekFind: async (_daemon, _query, unit) =>
            unit.kind === 'lane' && unit.lane === 'doing'
              ? {
                  body: {
                    v: 1,
                    tasks: [boardTask('F1', { title: 'Paint the shed' })],
                    next: null,
                    version: 1,
                    category: null,
                  },
                  savedAt,
                }
              : undefined,
          act: async () => {
            writes += 1;
            throw new Error('a kept card wrote');
          },
        }),
        fakeEnvironment(),
      );
      view = await mount(
        <BoardPage
          viewMemory={kanbanMemory()}
          callsigns={new Map()}
          machines={[{ connection: THIS_MACHINE, name: 'Laptop' }]}
          now={NOW}
          onNavigate={() => undefined}
          onSearch={() => undefined}
          phone={phone}
          search=""
          store={store}
        />,
      );
      const root = view.container;
      await settleUntil(() => root.textContent?.includes('Paint the shed') === true, 'the kept task', interact);
      expect(root.textContent).not.toContain('Reading the board');
      expect(root.querySelector('[data-stale-mark]')?.textContent).toMatch(
        named
          ? /^As of .+\. What changed on Laptop since then is not here yet\.$/u
          : /^As of .+\. What changed on Laptop since then is not here yet\. Some project names were not kept on this device\.$/u,
      );
      expect(root.textContent).toContain('7 done hidden');
      expect(root.textContent?.includes('A project on Laptop')).toBe(!named);
      expect(root.textContent?.includes('atlas')).toBe(named);
      expect(root.textContent).not.toContain(PROJECT.slice(0, 8));

      silent.reject(new Error('no connection'));
      await settleUntil(() => root.textContent?.includes('Laptop did not answer') === true, 'the reason', interact);
      expect(root.textContent).toContain('Paint the shed');
      expect(root.querySelector('[data-stale-mark]')).not.toBeNull();

      for (const button of [...root.querySelectorAll('button')]) await interact(() => button.click());
      expect(writes).toBe(0);
    });
  });
