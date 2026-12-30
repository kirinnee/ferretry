import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { ROUNDS_STOPS } from '../../../contract/index.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import type { BoardPort } from '../../../app/lib/board-client.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { ApproveSpec } from '../../../app/views/detail/work-sections.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';
import {
  CREATED,
  openTab,
  specState,
  specTask,
  stoodStill,
  timeByHand,
  tabsOf,
  withoutSight,
} from './work-detail-support.ts';

ensureDom();
timeByHand();

/**
 * THE SPEC AND THE TRIAGE OF A TASK'S PAGE, each its own tab: the spec with its versions and the owner's yes. The yes is offered from the
 * DAEMON's answer about where it stands now, never from the history; the review rounds and the watch are Loops' own panel in the `card.detail` slot.
 */

let view: Mounted | null = null;
let sightBack: () => void = () => undefined;
beforeEach(() => {
  sightBack = withoutSight();
});
afterEach(async () => {
  sightBack();
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T10:00:00.000Z');

const open = async (task: ReturnType<typeof boardTask>, port: Partial<BoardPort> = {}): Promise<HTMLElement> => {
  const store = new DaemonBoardStore(
    fakePort({
      card: async () => ({ card: task }),
      specState: async () => specState() as never,
      ...port,
    }),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardDetail
      machine={{ connection: laptop, name: 'Laptop' }}
      names={ferretNamer(new Map())}
      now={NOW}
      onClose={() => undefined}
      onNavigate={() => undefined}
      projectName={id => id}
      store={store}
      taskId={task.id}
    />,
  );
  await flush();
  await flush();
  return view.container;
};

const sections = (root: ParentNode): string[] =>
  [...root.querySelectorAll('[data-section]')].map(node => node.getAttribute('data-section') ?? '');

const answered = (task: ReturnType<typeof boardTask>) => ({
  task,
  made: [],
  approval: { state: 'approved', approver: 'owner', reasons: [] },
  retriage: [],
});

const approveButtons = (root: ParentNode): HTMLButtonElement[] =>
  [...root.querySelectorAll('button')].filter(button =>
    button.textContent?.includes('Approve version'),
  ) as HTMLButtonElement[];

describe('a Work task’s detail', () => {
  it('draws the triage, and the spec with its versions, in shared badges', async () => {
    const root = await open(specTask());
    expect(tabsOf(root).open).toBe('spec');
    expect(sections(root)).not.toContain('triage');
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('waiting for your yes');
    expect([...root.querySelectorAll('[data-list="versions"] li')].map(li => li.textContent)).toEqual([
      expect.stringContaining('v2 · current'),
      expect.stringContaining('replaced by version 2: cheaper please'),
    ]);
    await openTab(root, 'triage');
    expect(sections(root)).not.toContain('spec');
    expect(root.querySelector('[data-section="triage"] [data-list="questions"]')?.children.length).toBe(6);
    expect(root.querySelector('[data-section="triage"] [data-answer="no"]')?.textContent).toContain('place to change');
    expect(root.querySelectorAll('.kt-badge').length).toBeGreaterThan(5);
  });

  it('draws none of it for a task with no work block, and asks the daemon nothing', async () => {
    let asked = 0;
    const root = await open(boardTask('F1'), {
      specState: async () => {
        asked += 1;
        return null;
      },
    });
    expect(tabsOf(root).there.some(name => ['triage', 'spec'].includes(name))).toBe(false);
    expect(asked).toBe(0);
  });

  it('says no spec text on a read that left it out, and no assumptions', async () => {
    const task = specTask(
      {},
      { spec: { version: 2, bytes: 3 }, triage: { ...specTask().work?.triage, assumptions: [] } },
    );
    const root = await open(task);
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('is not on this read');
    await openTab(root, 'triage');
    expect(root.querySelector('[data-section="triage"]')?.textContent).toContain('No assumptions were written down');
  });

  it('says the state has not been read when the daemon cannot say, and offers no yes', async () => {
    const root = await open(specTask(), { specState: async () => null });
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('has not been read yet');
    expect(approveButtons(root)).toEqual([]);
  });
});

describe('the owner’s yes on a spec', () => {
  it('says beside the button, for a make task only, the real stops of rounds and nothing about money (the agenda ask says the same words)', async () => {
    const make = await open(specTask());
    expect(make.querySelector('.fy-work-approve__note')?.textContent).toBe(ROUNDS_STOPS);
    expect(make.querySelector('.fy-work-approve__note')?.textContent).not.toMatch(/money/u);
    expect(make.querySelector('.fy-work-approve')?.textContent).toContain('Approve version');
    await view?.unmount();
    const other = await open(specTask({}, { kind: 'find-out' }));
    expect(approveButtons(other)).toHaveLength(1);
    expect(other.querySelector('.fy-work-approve__note')).toBeNull();
    await view?.unmount();
    // Decided no loop: no rounds build it, so no stop of rounds is named; the line itself stands under the version.
    const line = 'Loop: no. A mistake here is easy to see.';
    const alone = await open(specTask(), {
      specState: async () => specState({ reasons: [{ code: 'no-loop', text: line }] }) as never,
    });
    expect(approveButtons(alone)).toHaveLength(1);
    expect(alone.querySelector('.fy-work-approve__note')).toBeNull();
    expect(alone.querySelector('[data-section="spec"]')?.textContent).toContain(line);
  });

  it('is offered from the daemon’s answer, and posts that version', async () => {
    const seen: (number | undefined)[] = [];
    const root = await open(specTask(), {
      approveSpec: async (_daemon, _id, version) => {
        seen.push(version);
        return { ok: true, value: answered(specTask()) } as never;
      },
    });
    await stoodStill();
    await interact(() => must(approveButtons(root)[0], 'the approve button').click());
    await flush();
    expect(seen).toEqual([2]);
    expect(root.querySelector('.fy-work-approve__refusal')).toBeNull();
  });

  it('after a replacement (v1 approved, then v2 written) offers the yes for version 2 though the history ends in a note', async () => {
    const task = specTask({}, {}, [
      {
        seq: 6,
        at: '2026-08-01T09:50:00.000Z',
        actor: { kind: 'ferret', name: 'x', ferret: 'x' },
        type: 'note',
        text: 'stop at the end of the round',
      },
    ]);
    const root = await open(task);
    expect(approveButtons(root).map(button => button.textContent)).toEqual([expect.stringContaining('version 2')]);
  });

  it('offers none for a spec parked at version 1, even with a history that says a yes is awaited', async () => {
    const task = specTask({}, { stage: 'parked', spec: { version: 1, bytes: 3, markdown: 'abc' } });
    const root = await open(task, {
      specState: async () =>
        specState({
          stage: 'parked',
          version: 1,
          state: 'none',
          approver: null,
          canApprove: false,
          reasons: [],
        }) as never,
    });
    await openTab(root, 'spec');
    expect(approveButtons(root)).toEqual([]);
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain(
      'no yes is awaited (the task is at parked)',
    );
  });

  it('is offered when the point read clipped the spec event out of its history window', async () => {
    const root = await open(specTask({ history: [CREATED] }));
    expect(approveButtons(root)).toHaveLength(1);
  });

  it('takes no press in the first moment of a text and sends the version once it stood still', async () => {
    const seen: (number | undefined)[] = [];
    const root = await open(specTask(), {
      approveSpec: async (_daemon, _id, version) => {
        seen.push(version);
        return { ok: true, value: answered(specTask()) } as never;
      },
    });
    await interact(() => must(approveButtons(root)[0], 'the approve button').click());
    await flush();
    expect(seen).toEqual([]);
    await stoodStill();
    await interact(() => must(approveButtons(root)[0], 'the approve button').click());
    await flush();
    expect(seen).toEqual([2]);
  });

  it('shows the daemon’s own sentence for a refusal and keeps the button', async () => {
    const root = await open(specTask(), {
      approveSpec: async () => ({ ok: false, error: { status: 403, message: 'not yours', boardCode: null } }) as never,
    });
    await stoodStill();
    await interact(() => must(approveButtons(root)[0], 'the approve button').click());
    await flush();
    expect(root.querySelector('.fy-work-approve__refusal')?.textContent).toBe(
      'Only the owner can say yes here: not yours',
    );
    expect(must(approveButtons(root)[0], 'the approve button').disabled).toBe(false);
  });

  it('says the machine did not answer when the call itself fails', async () => {
    const root = await open(specTask(), {
      approveSpec: async () => {
        throw new Error('gone');
      },
    });
    await stoodStill();
    await interact(() => must(approveButtons(root)[0], 'the approve button').click());
    await flush();
    expect(root.querySelector('.fy-work-approve__refusal')?.textContent).toContain('the machine did not answer');
  });

  it('is not offered once approved, or while the lead has to say yes, or when this caller may not say it', async () => {
    const approved = await open(
      specTask(
        {},
        { spec: { version: 2, bytes: 3, approved: { via: 'owner', at: '2026-08-01T09:30:00.000Z', by: 'owner' } } },
      ),
      { specState: async () => specState({ state: 'approved', canApprove: false, reasons: [] }) as never },
    );
    expect(approveButtons(approved)).toEqual([]);
    await view?.unmount();
    const lead = await open(specTask(), {
      specState: async () => specState({ state: 'waiting-lead', approver: 'lead', canApprove: false }) as never,
    });
    expect(lead.querySelector('[data-section="spec"]')?.textContent).toContain('waiting for a yes: its ferret decides');
    expect(approveButtons(lead)).toEqual([]);
    await view?.unmount();
    const helper = await open(specTask(), { specState: async () => specState({ canApprove: false }) as never });
    expect(approveButtons(helper)).toEqual([]);
  });
});

it('puts the daemon’s reason with the versions, under the text, when a find-out waits for its lead', async () => {
  const root = await open(specTask(), {
    specState: async () =>
      specState({
        state: 'waiting-lead',
        approver: 'lead',
        canApprove: false,
        reasons: [{ code: 'unbounded', text: 'The Bound is not in the Time: … form.' }],
      }) as never,
  });
  const reasons = must(root.querySelector('[aria-label="Why approval is needed"]'), 'approval reasons');
  expect(reasons.textContent).toContain('The Bound is not in the Time: … form.');
  expect(reasons.closest('[data-section="versions"]')).not.toBeNull();
  expect(approveButtons(root)).toHaveLength(0);
});

describe('the refusal under Approve', () => {
  it('is brought into view when it appears, not at every drawing, and again for the refusal of a new press', async () => {
    const seen: string[] = [];
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) {
        seen.push(this.getAttribute('role') ?? '');
      },
    });
    try {
      const scene = (note: string) => (
        <ApproveSpec note={note} onApprove={() => Promise.reject(new Error('gone'))} version={2} waits={false} />
      );
      view = await mount(scene('one'));
      const root = view.container as HTMLElement;
      const press = async (): Promise<void> => {
        await interact(() => must(root.querySelector('button'), 'Approve').click());
        await flush();
      };
      await press();
      expect(root.querySelector('[role="alert"]')?.textContent).toContain('did not answer');
      expect(seen).toEqual(['alert']);
      await view.render(scene('two'));
      await view.render(scene('three'));
      expect(seen).toEqual(['alert']);
      await press();
      expect(seen).toEqual(['alert', 'alert']);
    } finally {
      if (own === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      else Object.defineProperty(Element.prototype, 'scrollIntoView', own);
    }
  });
});
