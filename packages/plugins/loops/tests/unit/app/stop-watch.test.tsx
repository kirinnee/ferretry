/** STOP STANDS WHERE A WATCH IS SHOWN: in the Watches tab of its topic and on the page of its task, for whoever may, while it looks. */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  interact,
  mount,
  type Mounted,
  noteClientDaemon,
  settleUntil,
  WithViewPlace,
} from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { taskWatchPanel } from '../../../app/views/task-watch.tsx';
import { topicWatches } from '../../../app/views/topic-watches.tsx';
import { taskView } from '../../support/task-view.ts';
import { spec } from '../../support/watch-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const DIGEST = 'a'.repeat(64);
type Over = Readonly<Record<string, unknown>>;
const watchRow = (over: Over = {}) => ({
  task: 'F2',
  state: 'active',
  approval: 'approved',
  digest: DIGEST,
  lead: 'fy-lead',
  creator: 'fy-lead',
  spec: spec(),
  stats: { checks: 3, wakes: 0, quietRun: 3, startedAt: '2026-12-18T17:00:00.000Z', failuresInARow: 0 },
  brokenReported: false,
  window: { state: 'running', canProve: false },
  recent: [],
  ...over,
});

/**
 * A machine with one watch task; `refuses`: the stop is refused, for the watch changed since it was read; `dark`: and nothing can be read after it. `kind`: what the
 * Board says the task is, `undefined` while it does not answer.
 */
const machine = (first: Over | number, refuses: boolean | 'dark' = false, kind?: string) => {
  let held: Over | number = typeof first === 'number' ? first : watchRow(first);
  const stops: unknown[] = [];
  let reads = 0;
  const client = {
    call: async (route: string, init?: { params?: unknown; body?: unknown }) => {
      if (route === 'GET /v1/board/topics/:ask')
        return {
          topic: { id: 'A7', title: 'The garden', state: 'open' },
          top: ['F2'],
          tasks: [
            {
              id: 'F2',
              title: 'The fountain',
              parent: null,
              lane: 'doing',
              stage: 'work',
              kind: 'watch',
              owner: 'lead',
              assignee: null,
              open: true,
              waits: [],
              children: [],
            },
          ],
          lanes: {},
          counts: { total: 1, open: 1, closed: 0 },
          todo: [],
          truncated: false,
        };
      if (route === 'POST /v1/watches/:task/stop') {
        stops.push({ params: init?.params, body: init?.body });
        if (refuses === 'dark') held = 500;
        if (refuses !== false) throw Object.assign(new Error('the watch changed since you read it'), { status: 409 });
        held = watchRow({ state: 'stopped', window: { state: 'stopped', canProve: false } });
        return held;
      }
      if (route === 'GET /v1/board/tasks/:taskId') {
        if (kind === undefined) throw Object.assign(new Error('no answer'), { status: 503 });
        return { task: taskView('F2', { work: { kind, stage: 'work' } }) };
      }
      reads += 1;
      if (typeof held === 'number') throw Object.assign(new Error('no watch'), { status: held });
      return held;
    },
  };
  return { client, stops, reads: () => reads };
};

const PLACES: readonly (readonly [string, (client: never) => AppComponent<PanelProps>, string])[] = [
  ['the Watches tab of its topic', topicWatches, 'A7'],
  ['the page of its task', taskWatchPanel, 'F2'],
];

const draw = async (
  panel: (client: never) => AppComponent<PanelProps>,
  subject: string,
  client: object,
  mayNot = false,
): Promise<HTMLElement> => {
  noteClientDaemon(client, 'd1');
  const Panel = panel(client as never) as (props: PanelProps) => React.ReactNode;
  mounted = await mount(
    <WithViewPlace
      place={
        {
          daemon: 'd1',
          machine: 'studio',
          online: true,
          authorityOf: () => (mayNot ? { kind: 'refused', refusal: 'device-not-granted' } : { kind: 'open' }),
        } as never
      }
    >
      <RouterProvider>
        <Panel {...({ subject } as PanelProps)} />
      </RouterProvider>
    </WithViewPlace>,
  );
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
  return mounted.container as HTMLElement;
};
const button = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('[data-watch-stop="F2"]');

for (const [place, panel, subject] of PLACES)
  describe(`a watch on ${place}`, () => {
    it('is stopped by one press, exactly the start that is shown, and says so at once', async () => {
      const { client, stops } = machine({});
      const root = await draw(panel, subject, client);
      expect(root.textContent).toContain('Active. The window is open.');
      expect(root.querySelector('[data-watch-what]')?.textContent).toBe(
        'Runs tail -n 5 app.log every minute, until stopped.',
      );
      await interact(() => button(root)?.click());
      await settleUntil(() => root.textContent?.includes('Stopped.') === true, 'it says that it stopped', interact);
      expect(stops).toEqual([{ params: { task: 'F2' }, body: { digest: DIGEST } }]);
      expect(button(root)).toBeNull();
    });

    it('says why nothing was stopped, and reads the watch again', async () => {
      const { client, reads } = machine({}, true);
      const root = await draw(panel, subject, client);
      const before = reads();
      await interact(() => button(root)?.click());
      await settleUntil(() => root.querySelector('[data-refused]') !== null, 'the refusal', interact);
      expect(root.querySelector('[data-refused]')?.textContent).toContain('the watch changed since you read it');
      await settleUntil(() => reads() > before, 'it is read again', interact);
      expect(button(root)?.disabled).toBe(false);
    });

    it('says when it told its ferret as often as it may in a day', async () => {
      const root = await draw(panel, subject, machine({ messagesToday: 10 }).client);
      expect(root.querySelector('[data-messages-full]')?.textContent).toContain('10');
      expect(button(root)).not.toBeNull();
    });

    it('has no Stop on a device that may only look, on one that waits for the yes, and on one that is over', async () => {
      const looks = await draw(panel, subject, machine({}).client, true);
      expect(looks.textContent).toContain('Active.');
      expect(button(looks)).toBeNull();
      for (const over of [{ approval: 'pending' }, { state: 'ended' }, { state: 'stopped' }]) {
        await mounted?.unmount();
        const root = await draw(panel, subject, machine(over).client);
        expect(root.querySelector('[data-quiet]')).not.toBeNull();
        expect(button(root)).toBeNull();
      }
    });
  });

describe('the page of a task', () => {
  it('draws nothing where the task has no watch', async () => {
    const nothing: readonly (readonly [number, string | undefined])[] = [
      [404, 'watch'],
      [500, 'make'],
      [500, undefined],
    ];
    for (const [status, kind] of nothing) {
      const root = await draw(taskWatchPanel, 'F2', machine(status, false, kind).client);
      expect(root.textContent).toBe('');
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('says that its watch could not be read, so Stop is not gone without a word', async () => {
    const root = await draw(taskWatchPanel, 'F2', machine(500, false, 'watch').client);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'The watch could not be read. Open this page again to stop it.',
    );
    expect(button(root)).toBeNull();
    await mounted?.unmount();
    const looks = await draw(taskWatchPanel, 'F2', machine(500, false, 'watch').client, true);
    expect(looks.querySelector('[role="alert"]')?.textContent).toBe('The watch could not be read.');
  });

  it('says so too when the one it showed can be read no more', async () => {
    const root = await draw(taskWatchPanel, 'F2', machine({}, 'dark').client);
    await interact(() => button(root)?.click());
    await settleUntil(() => button(root) === null, 'it is read again', interact);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The watch could not be read.');
  });
});
