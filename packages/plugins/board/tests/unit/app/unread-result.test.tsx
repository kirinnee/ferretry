/** What the owner has not read, first on its task's page: read when its end stood in sight, on a device that may act on the board. Every name is invented. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  WithViewPlace,
} from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { TO_READ_PREFIX, UNREAD_KIND } from '../../../contract/index.ts';
import { END_SEEN_MS } from '../../../app/hooks/use-end-seen.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { boardTask, flush, laptop } from './board-support.ts';

ensureDom();
const SINCE = '2026-08-01T10:00:00.000Z';
const ACT = 'POST /v1/board/tasks/:taskId';
const restore = rememberOwn(globalThis, 'IntersectionObserver');
let view: Mounted | null = null;
let clock: ManualClock;
let watchers: ((seen: boolean) => void)[] = [];
class Screen {
  readonly tell: (seen: boolean) => void;
  constructor(back: (entries: readonly { readonly isIntersecting: boolean }[]) => void) {
    this.tell = seen => back([{ isIntersecting: seen }]);
  }
  observe(): void {
    watchers.push(this.tell);
  }
  disconnect(): void {
    watchers = watchers.filter(each => each !== this.tell);
  }
}
beforeEach(() => {
  clock = installManualClock();
  watchers = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = Screen;
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  restore();
  clock.restore();
});

const unread = (...texts: readonly string[]) => ({
  title: 'Bean tips',
  badges: ['needs-you'],
  worldBlocks: [
    { kind: UNREAD_KIND, on: null, freedBy: 'by-hand', since: SINCE, note: 'No ferret told you the result.' },
  ],
  history: [
    { type: 'created', seq: 1, at: SINCE, actor: { kind: 'daemon' }, laneId: 'new' },
    ...texts.map((text, at) => ({
      ...{ type: 'note', seq: at + 2, at: SINCE, actor: { kind: 'daemon' } },
      text: `${TO_READ_PREFIX}${text}`,
    })),
  ],
});

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 4; turn += 1) await interact(() => flush());
};

const open = async (
  given: {
    readonly task?: object;
    readonly authority?: object;
    readonly act?: () => unknown;
    readonly now?: number;
  } = {},
) => {
  let now: Record<string, unknown> = { ...(given.task ?? unread('It is finished.')) };
  const sent: unknown[] = [];
  const client = {
    call: async (route: string, init?: { readonly body?: unknown }) => {
      if (route === 'GET /v1/board/tasks/:taskId') return { task: boardTask('F1', now) };
      if (route !== ACT) throw Object.assign(new Error('no such route'), { status: 404 });
      sent.push(init?.body);
      await given.act?.();
      now = { title: 'Bean tips' };
      return { task: boardTask('F1', now) };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const place = {
    ...{ daemon: 'laptop', machine: 'Laptop', online: true, authorityOf: () => given.authority ?? { kind: 'open' } },
    press: async (act: () => Promise<unknown>) => await act(),
  };
  view = await mount(
    <WithViewPlace place={place as never}>
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={given.now ?? Date.parse(SINCE)}
        onClose={() => undefined}
        onNavigate={() => undefined}
        projectName={() => 'Garden'}
        store={boardRuntimeOf(client).store}
        taskId="F1"
      />
    </WithViewPlace>,
  );
  await settle();
  const root = view.container;
  const end = async (seen: boolean, forMs = END_SEEN_MS): Promise<void> => {
    await interact(() => {
      for (const tell of [...watchers]) tell(seen);
      clock.advance(forMs);
    });
    await settle();
  };
  return { sent, end, shown: () => root.querySelector('[data-section="unread"]')?.textContent ?? undefined };
};

describe('what the owner has not read, on the page of its task', () => {
  it('stands there whole, and is read when its end stood in sight for a moment, not before', async () => {
    const { sent, end, shown } = await open({ task: unread('It is finished.', 'You wrote: the gate is still red') });
    expect(shown()).toContain('No ferret told you the result.');
    expect(shown()).toContain('It is finished.');
    expect(shown()).toContain('You wrote: the gate is still red');
    expect(sent).toEqual([]);
    await end(true, END_SEEN_MS - 1);
    await end(false);
    expect(sent).toEqual([]);
    await end(true);
    expect(sent).toEqual([{ action: 'unblock', kind: UNREAD_KIND, reason: 'read on its page' }]);
    // It is off the board now, and the reader still has the words.
    expect(shown()).toContain('It is finished.');
    await end(true);
    expect(sent).toHaveLength(1);
  });

  it('is read by its line alone when its words never came, and not while they may still come', async () => {
    for (const [after, reads] of [
      [59_000, 0],
      [61_000, 1],
    ] as const) {
      const { sent, end, shown } = await open({ task: unread(), now: Date.parse(SINCE) + after });
      expect(shown()).toContain('No ferret told you the result.');
      await end(true);
      expect(sent).toHaveLength(reads);
      await view?.unmount();
    }
  });

  it('is only shown to a device that may not act on the board', async () => {
    for (const authority of [{ kind: 'hidden' }]) {
      const { sent, end, shown } = await open({ authority });
      expect(shown()).toContain('It is finished.');
      await end(true);
      expect(sent).toEqual([]);
      await view?.unmount();
    }
  });

  it('says nothing when another device read it first', async () => {
    const { sent, end, shown } = await open({
      act: () => {
        throw Object.assign(new Error('&F1 has no such wait'), { status: 400 });
      },
    });
    await end(true);
    expect(sent).toHaveLength(1);
    expect(shown()).toContain('It is finished.');
    expect(document.body.textContent).not.toContain('no such wait');
  });

  it('is not there on any other task, and is not read before its words are here', async () => {
    expect((await open({ task: { title: 'Bean tips' } })).shown()).toBeUndefined();
    await view?.unmount();
    const { sent, end } = await open({ task: unread() });
    await end(true);
    expect(sent).toEqual([]);
  });
});
