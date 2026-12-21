import { afterEach, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { boardPrivate } from '../../../app/lib/board-private-preference.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { COUNTS, fakeEnvironment, fakePort, PROJECT } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  boardPrivate.set(false);
});

it.each([false, true])(
  'explains private-only projects and offers Show, with nine empty lane headings (phone=%s)',
  async phone => {
    const searches: string[] = [];
    const store = new DaemonBoardStore(
      fakePort({
        projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/work/ferretry' }] as never,
        counts: async () => ({
          counts: { ...COUNTS, privateHidden: 20 },
          lanes: { [PROJECT]: {} },
          version: 1,
          quarantined: [],
        }),
      }),
      fakeEnvironment(),
    );
    view = await mount(
      <BoardPage
        callsigns={new Map()}
        machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
        now={0}
        onNavigate={() => undefined}
        onSearch={next => searches.push(next)}
        phone={phone}
        search={`project=${PROJECT}&agents=0`}
        store={store}
      />,
    );
    const root = view.container;
    await settleUntil(() => root.querySelector('.fy-board__private') !== null, 'hidden private count', interact);
    expect(root.querySelector('.fy-board__private')?.textContent).toContain('20 private tasks hidden');
    expect(root.querySelectorAll(phone ? '.fy-board-phone__chip' : '.fy-board-lane')).toHaveLength(9);
    await interact(() => must(root.querySelector<HTMLButtonElement>('.fy-board__private button'), 'Show').click());
    expect(searches.at(-1)).toContain('agents=1');
  },
);
