import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import type { BoardPort } from '../../../app/lib/board-client.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardTask, fakeEnvironment, fakePort, flush, laneSetFor, laptop } from './board-support.ts';
import { NO_LOOPS } from '../../../app/lib/work-detail-client.ts';
import { CREATED, ROUNDS, RUN, specTask, WATCH } from './work-detail-support.ts';

ensureDom();

/** A WORK TASK'S DETAIL: triage, spec with versions and the owner's yes, rounds and watch; a task with no work block draws none of it. */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T10:00:00.000Z');

const open = async (task: ReturnType<typeof boardTask>, port: Partial<BoardPort> = {}): Promise<HTMLElement> => {
  const store = new DaemonBoardStore(
    fakePort({ card: async () => ({ card: task, laneSet: laneSetFor() }), ...port }),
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
  laneSet: laneSetFor(),
  made: [],
  approval: { state: 'approved', approver: 'owner', reasons: [] },
  retriage: [],
});

describe('a Work task’s detail', () => {
  it('draws the triage, the spec and its versions, the rounds and the watch', async () => {
    const root = await open(specTask(), { workLoops: async () => ({ rounds: ROUNDS, run: RUN, watch: WATCH }) });
    expect(sections(root)).toEqual(expect.arrayContaining(['triage', 'spec', 'rounds', 'watch']));
    expect(root.querySelector('[data-section="triage"] [data-list="questions"]')?.children.length).toBe(6);
    expect(root.querySelector('[data-section="triage"] [data-answer="no"]')?.textContent).toContain('place to change');
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('waiting for your yes');
    expect([...root.querySelectorAll('[data-list="versions"] li')].map(li => li.textContent)).toEqual([
      expect.stringContaining('v2 · current'),
      expect.stringContaining('replaced by version 2: cheaper please'),
    ]);
    expect(root.querySelector('[data-section="rounds"]')?.textContent).toContain('stopped by the breaker');
    expect(root.querySelector('[data-list="needs"]')?.textContent).toContain('Problem fnd-1');
    expect(root.querySelector('[data-list="verify"]')?.textContent).toContain('Problem fnd-2');
    expect(root.querySelector('[data-list="notes"]')?.textContent).toContain('Problem fnd-3');
    expect(root.querySelector('[data-list="verdicts"]')?.textContent).toContain('ready');
    expect(root.querySelector('[data-section="watch"]')?.textContent).toContain('12 (1 woke the lead)');
    expect(root.querySelectorAll('[data-list="checks"] li').length).toBe(2);
  });

  it('draws none of it for a task with no work block, and reads no loops for it', async () => {
    let read = 0;
    const root = await open(boardTask('F1'), {
      workLoops: async () => {
        read += 1;
        return NO_LOOPS;
      },
    });
    expect(sections(root).some(name => ['triage', 'spec', 'rounds', 'watch'].includes(name))).toBe(false);
    expect(read).toBe(0);
  });

  it('says there is no round yet, and no spec text on a read that left it out, and no assumptions', async () => {
    const task = specTask(
      {},
      { spec: { version: 2, bytes: 3 }, triage: { ...specTask().work?.triage, assumptions: [] } },
    );
    const root = await open(task, { workLoops: async () => NO_LOOPS });
    expect(root.querySelector('[data-section="rounds"]')?.textContent).toContain('No review round has started');
    expect(root.querySelector('[data-section="spec"]')?.textContent).toContain('is not on this read');
    expect(root.querySelector('[data-section="triage"]')?.textContent).toContain('No assumptions were written down');
    expect(root.querySelector('[data-section="watch"]')).toBeNull();
  });

  it('survives loops that cannot be read: the sections stay and the page does not break', async () => {
    const root = await open(specTask(), {
      workLoops: async () => {
        throw new Error('down');
      },
    });
    expect(sections(root)).toEqual(expect.arrayContaining(['triage', 'spec', 'rounds']));
    expect(root.querySelector('[data-section="watch"]')).toBeNull();
  });

  it('draws a round with a missed head, a ruled need, a passed run and a pending watch', async () => {
    const root = await open(specTask(), {
      workLoops: async () => ({
        rounds: { ...ROUNDS, round: { ...ROUNDS.round!, headSha: null, missed: true }, rulings: [{} as never] },
        run: { ...RUN, state: 'passed', reason: null },
        watch: { ...WATCH, approval: 'pending' },
      }),
    });
    expect(root.querySelector('[data-round]')?.textContent).toContain('missed');
    expect(root.querySelector('[data-round]')?.textContent).toContain('ruled “does not block”');
    expect(root.querySelector('[data-run="passed"]')?.textContent).toContain('the judge said it is ready');
    expect(root.querySelector('[data-section="watch"]')?.textContent).toContain('no probe has run');
  });
});

describe('the owner’s yes on a spec', () => {
  const approveButton = (root: ParentNode): HTMLButtonElement =>
    must(
      [...root.querySelectorAll('button')].find(button => button.textContent?.includes('Approve version 2')),
      'the approve button',
    ) as HTMLButtonElement;

  it('is offered only while the spec waits for the owner, and posts that version', async () => {
    const seen: (number | undefined)[] = [];
    const root = await open(specTask(), {
      approveSpec: async (_daemon, _id, version) => {
        seen.push(version);
        return { ok: true, value: answered(specTask()) } as never;
      },
    });
    await interact(() => approveButton(root).click());
    await flush();
    expect(seen).toEqual([2]);
    expect(root.querySelector('.fy-work-approve__refusal')).toBeNull();
  });

  it('shows the daemon’s own sentence for a refusal and keeps the button', async () => {
    const root = await open(specTask(), {
      approveSpec: async () => ({ ok: false, error: { status: 403, message: 'not yours', boardCode: null } }) as never,
    });
    await interact(() => approveButton(root).click());
    await flush();
    expect(root.querySelector('.fy-work-approve__refusal')?.textContent).toBe(
      'Only the owner can say yes here: not yours',
    );
    expect(approveButton(root).disabled).toBe(false);
  });

  it('says the machine did not answer when the call itself fails', async () => {
    const root = await open(specTask(), {
      approveSpec: async () => {
        throw new Error('gone');
      },
    });
    await interact(() => approveButton(root).click());
    await flush();
    expect(root.querySelector('.fy-work-approve__refusal')?.textContent).toContain('the machine did not answer');
  });

  it('is not offered once approved, or while the lead has to say yes', async () => {
    const approved = await open(
      specTask(
        {},
        { spec: { version: 2, bytes: 3, approved: { via: 'owner', at: '2026-08-01T09:30:00.000Z', by: 'owner' } } },
      ),
    );
    expect([...approved.querySelectorAll('button')].some(button => button.textContent?.includes('Approve'))).toBe(
      false,
    );
    await view?.unmount();
    const lead = await open(
      specTask({}, {}, [
        {
          seq: 6,
          at: '2026-08-01T09:45:00.000Z',
          actor: { kind: 'ferret', name: 'x', ferret: 'x' },
          type: 'spec-written',
          version: 2,
          bytes: 3,
          approver: 'lead',
        },
      ]),
    );
    expect(lead.querySelector('[data-section="spec"]')?.textContent).toContain('waiting for the lead’s yes');
  });
});

describe('a spec with no history in this window', () => {
  it('says no yes is recorded and that the version has no record, without an approve button', async () => {
    const root = await open(specTask({ history: [CREATED] }));
    const spec = root.querySelector('[data-section="spec"]');
    expect(spec?.textContent).toContain('no yes recorded yet');
    expect(spec?.textContent).toContain('no record in this history window');
    expect([...root.querySelectorAll('button')].some(button => button.textContent?.includes('Approve'))).toBe(false);
  });
});
