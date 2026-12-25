import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, WithViewPlace } from '@ferretry/app/testing';
import { ROUNDS_STOPS } from '../../../contract/index.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import type { BoardPort } from '../../../app/lib/board-client.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';
import { CREATED, specState, specTask } from './work-detail-support.ts';

ensureDom();

/**
 * A WORK TASK'S DETAIL: the triage and the spec with its versions and the owner's yes. The yes is offered from the DAEMON's answer
 * about where it stands now, never from the history; the review rounds and the watch are Loops' own panel in the `card.detail` slot.
 */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T10:00:00.000Z');

/**
 * The view place of ONE real machine (its paired id is not the board's own 'this'): it answers for what this device may change there, and
 * says `unknown` for every other capability, as the shell's grants cache does for a machine it has not read.
 */
const placeAnswering = (change: { readonly kind: string; readonly refusal?: string }) =>
  ({
    daemon: 'fy_daemon_paired_1',
    machine: 'Laptop',
    online: true,
    authority: (capability: string, axis: string) =>
      capability === 'fleet' && axis === 'configure' ? change : { kind: 'unknown' },
    authorityOf: () => ({ kind: 'unknown' }),
    press: async <T,>(act: () => Promise<T>) => await act(),
  }) as never;

const open = async (
  task: ReturnType<typeof boardTask>,
  port: Partial<BoardPort> = {},
  authority?: { readonly kind: string; readonly refusal?: string },
): Promise<HTMLElement> => {
  const store = new DaemonBoardStore(
    fakePort({
      card: async () => ({ card: task }),
      specState: async () => specState() as never,
      ...port,
    }),
    fakeEnvironment(),
  );
  view = await mount(
    <WithViewPlace place={authority === undefined ? null : placeAnswering(authority)}>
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
        taskId={task.id}
      />
    </WithViewPlace>,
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
  it('draws no Approve for a LIMITED device (it reads and chats), says one line instead, and keeps it for a full and an unknown one', async () => {
    const limited = await open(specTask(), {}, { kind: 'refused', refusal: 'device-not-granted' });
    expect(approveButtons(limited)).toHaveLength(0);
    expect(limited.querySelector('[data-ask-limited]')?.textContent).toBe(
      'This device can read and chat. Answer on another one, or at the computer.',
    );
    await view?.unmount();
    const full = await open(specTask(), {}, { kind: 'open' });
    expect(approveButtons(full)).toHaveLength(1);
    expect(full.querySelector('[data-ask-limited]')).toBeNull();
    await view?.unmount();
    const unknown = await open(specTask(), {}, { kind: 'unknown' });
    expect(approveButtons(unknown)).toHaveLength(1);
    await view?.unmount();
    // Outside a per-daemon view (no place at all) nothing is known, so the button stays as before.
    const none = await open(specTask());
    expect(approveButtons(none)).toHaveLength(1);
  });

  it('draws the triage, and the spec with its versions, in shared badges', async () => {
    const root = await open(specTask());
    expect(sections(root)).toEqual(expect.arrayContaining(['triage', 'spec']));
    expect(sections(root)).not.toContain('rounds');
    expect(sections(root)).not.toContain('watch');
    expect(root.querySelector('[data-section="triage"] [data-list="questions"]')?.children.length).toBe(6);
    expect(root.querySelector('[data-section="triage"] [data-answer="no"]')?.textContent).toContain('place to change');
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('waiting for your yes');
    expect([...root.querySelectorAll('[data-list="versions"] li')].map(li => li.textContent)).toEqual([
      expect.stringContaining('v2 · current'),
      expect.stringContaining('replaced by version 2: cheaper please'),
    ]);
    expect(root.querySelectorAll('.kt-badge').length).toBeGreaterThan(8);
    expect(root.querySelector('.fy-work-tag')).toBeNull();
  });

  it('draws none of it for a task with no work block, and asks the daemon nothing', async () => {
    let asked = 0;
    const root = await open(boardTask('F1'), {
      specState: async () => {
        asked += 1;
        return null;
      },
    });
    expect(sections(root).some(name => ['triage', 'spec'].includes(name))).toBe(false);
    expect(asked).toBe(0);
  });

  it('says no spec text on a read that left it out, and no assumptions', async () => {
    const task = specTask(
      {},
      { spec: { version: 2, bytes: 3 }, triage: { ...specTask().work?.triage, assumptions: [] } },
    );
    const root = await open(task);
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('is not on this read');
    expect(root.querySelector('[data-section="triage"]')?.textContent).toContain('No assumptions were written down');
  });

  it('says the state has not been read when the daemon cannot say, and offers no yes', async () => {
    const root = await open(specTask(), { specState: async () => null });
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('has not been read yet');
    expect(approveButtons(root)).toEqual([]);
  });
});

describe('the owner’s yes on a spec', () => {
  it('says beside the button, for a make task only, that rounds have no money limit yet (the agenda ask says the same words)', async () => {
    const make = await open(specTask());
    expect(make.querySelector('.fy-work-approve__note')?.textContent).toBe(ROUNDS_STOPS);
    expect(make.querySelector('.fy-work-approve')?.textContent).toContain('Approve version');
    await view?.unmount();
    const other = await open(specTask({}, { kind: 'find-out' }));
    expect(approveButtons(other)).toHaveLength(1);
    expect(other.querySelector('.fy-work-approve__note')).toBeNull();
  });

  it('is offered from the daemon’s answer, and posts that version', async () => {
    const seen: (number | undefined)[] = [];
    const root = await open(specTask(), {
      approveSpec: async (_daemon, _id, version) => {
        seen.push(version);
        return { ok: true, value: answered(specTask()) } as never;
      },
    });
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
    expect(approveButtons(root)).toEqual([]);
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain(
      'no yes is awaited (the task is at parked)',
    );
  });

  it('is offered when the point read clipped the spec event out of its history window', async () => {
    const root = await open(specTask({ history: [CREATED] }));
    expect(approveButtons(root)).toHaveLength(1);
  });

  it('shows the daemon’s own sentence for a refusal and keeps the button', async () => {
    const root = await open(specTask(), {
      approveSpec: async () => ({ ok: false, error: { status: 403, message: 'not yours', boardCode: null } }) as never,
    });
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
    expect(lead.querySelector('[data-section="spec"]')?.textContent).toContain('waiting for the lead’s yes');
    expect(approveButtons(lead)).toEqual([]);
    await view?.unmount();
    const helper = await open(specTask(), { specState: async () => specState({ canApprove: false }) as never });
    expect(approveButtons(helper)).toEqual([]);
  });
});

it('puts the daemon’s reason below the state when a find-out waits for its lead', async () => {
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
  expect(reasons.previousElementSibling?.className).toBe('fy-work-state');
  expect(approveButtons(root)).toHaveLength(0);
});
