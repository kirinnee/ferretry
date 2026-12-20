import { describe, it } from 'bun:test';
import type { TaskEvent, PrLink } from '@ferretry/plugin-board/contract';
import type { KeptJob } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import {
  FOCUS_HISTORY_LINES,
  focusTaskBrief,
  keptJobsSection,
  type WardenFocusTask,
  wardenResumeMessage,
} from '../../daemon/lib/index.ts';
import { lanes, PROJECT } from '../support/board.ts';
import { taskView } from './board-fixtures.ts';

const pr = (overrides: Partial<PrLink> = {}): PrLink => ({
  url: 'https://github.com/kirinnee/ferretry/pull/42',
  number: 42,
  repo: 'kirinnee/ferretry',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: '2026-10-30T10:00:00.000Z' as Instant,
  ...overrides,
});

const note = (seq: number, text: string): TaskEvent => ({
  seq,
  at: `2026-10-30T10:0${seq}:00.000Z` as Instant,
  actor: { kind: 'ferret', name: 'worker', ferret: 'worker' },
  type: 'note',
  text,
});

const focus = (task = taskView({ title: 'Ship the thing' })): WardenFocusTask => ({ task, laneSet: lanes(PROJECT) });

describe('focusCardBrief', () => {
  it('should name the card and its lane, and quote the ask verbatim with where it came from', () => {
    // Act
    const text = focusTaskBrief(focus());

    // Assert
    should(text.split('\n').slice(0, 5)).eql([
      'Your task: &F1 — Ship the thing',
      'Lane: Implement',
      '',
      'The ask, verbatim (owner):',
      'build the board',
    ]);
    should(text).endWith(
      'Carry on with &F1: move it as you work (`fy task move F1 <lane>`), and note why if you stop.',
    );
  });

  it('should not tell a sub-ferret to move its task: the task moves itself', () => {
    // Act
    const text = focusTaskBrief({ ...focus(), subFerret: true });

    // Assert
    should(text).endWith(
      'Carry on with &F1: your task moves itself (start, PR, merge, `fy signal done`); note why if you stop.',
    );
    should(text).not.containEql('fy task move');
  });

  it('should quote every clarification verbatim', () => {
    // Arrange
    const task = taskView({
      clarifications: [
        { text: 'and in dark mode', source: 'chat://2', at: '2026-10-30T10:00:00.000Z', by: { kind: 'owner' } },
        { text: 'not on Sundays', source: 'chat://3', at: '2026-10-30T10:00:00.000Z', by: { kind: 'owner' } },
      ],
    });

    // Act
    const text = focusTaskBrief(focus(task));

    // Assert
    should(text).containEql('Clarified, verbatim (chat://2):\nand in dark mode');
    should(text).containEql('Clarified, verbatim (chat://3):\nnot on Sundays');
  });

  it('should list every link, a draft PR as a draft', () => {
    // Arrange
    const task = taskView({
      links: {
        prs: [pr(), pr({ url: 'https://github.com/kirinnee/ferretry/pull/43', number: 43, draft: true })],
        branch: 'feat/board',
        commits: ['abc1234'],
        docs: ['docs/board.md'],
      },
    });

    // Act
    const text = focusTaskBrief(focus(task));

    // Assert
    should(text).containEql(
      [
        'Links:',
        '- PR #42 https://github.com/kirinnee/ferretry/pull/42 (open)',
        '- PR #43 https://github.com/kirinnee/ferretry/pull/43 (draft)',
        '- branch feat/board',
        '- commit abc1234',
        '- doc docs/board.md',
      ].join('\n'),
    );
  });

  it('should leave the links out when there are none', () => {
    // Act + Assert
    should(focusTaskBrief(focus())).not.containEql('Links:');
  });

  it(`should show the newest ${FOCUS_HISTORY_LINES} history lines, in the words fy task show uses`, () => {
    // Arrange
    const base = taskView();
    const history = [...base.history, ...[2, 3, 4, 5, 6, 7].map(seq => note(seq, `step ${seq}`))];

    // Act
    const text = focusTaskBrief(focus({ ...base, history }));

    // Assert
    const shown = text.split('\n').filter(line => line.startsWith('- 2026'));
    should(shown).eql([
      '- 2026-10-30T10:03:00.000Z  note: step 3',
      '- 2026-10-30T10:04:00.000Z  note: step 4',
      '- 2026-10-30T10:05:00.000Z  note: step 5',
      '- 2026-10-30T10:06:00.000Z  note: step 6',
      '- 2026-10-30T10:07:00.000Z  note: step 7',
    ]);
  });

  it('should name lanes by id when the board’s lanes are unknown', () => {
    // Act
    const text = focusTaskBrief({ task: taskView(), laneSet: null });

    // Assert
    should(text).containEql('Lane: implement');
    should(text).containEql('created in implement');
  });

  it('should name a ferret in its history by its session id', () => {
    // Arrange
    const base = taskView();
    const assigned: TaskEvent = {
      seq: 2,
      at: '2026-10-30T10:02:00.000Z' as Instant,
      actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
      type: 'assigned',
      from: 'lead',
      to: 'worker',
    };

    // Act
    const text = focusTaskBrief(focus({ ...base, history: [...base.history, assigned] }));

    // Assert
    should(text).containEql('- 2026-10-30T10:02:00.000Z  assigned lead → worker');
  });
});

describe('wardenResumeMessage', () => {
  it('should say the Warden resumed the ferret, why, and hand it the card', () => {
    // Act
    const text = wardenResumeMessage('resume', 'its turn died but the work should continue.', focus());

    // Assert
    should(text).startWith(
      "Ferretry's Warden resumed you: its turn died but the work should continue. Re-read your last turn, then continue from where you stopped, on the task below.\n\nYour task: ",
    );
    should(text).not.containEql('not from the owner');
    should(text).containEql('continue from where you stopped, on the task below.\n\nYour task: &F1 — Ship the thing');
  });

  it('should say a restart kept the conversation', () => {
    // Act
    const text = wardenResumeMessage('restart', 'its process is frozen', focus());

    // Assert
    should(text).startWith("Ferretry's Warden restarted you with your conversation intact: its process is frozen.");
  });
});

const NOW_MS = Date.parse('2026-12-19T20:10:00.000Z');
const job = (over: Partial<KeptJob> = {}): KeptJob => ({
  id: 'a1b2c3d4e5f6',
  name: 'dev-server',
  state: 'running',
  startedAt: '2026-12-19T20:00:00.000Z',
  unreported: false,
  ...over,
});

describe('keptJobsSection', () => {
  it('should name each running job with its age and the exact line to re-attach it', () => {
    // Act
    const text = keptJobsSection(
      [job(), job({ id: '0f0f0f0f0f0f', name: 'tests', startedAt: '2026-12-19T20:09:40.000Z' })],
      NOW_MS,
    );

    // Assert
    should(text).equal(
      [
        'Your jobs',
        '',
        'Ferretry kept these background jobs running through the restart:',
        '- `dev-server` (id a1b2c3d4e5f6, running 10 min): re-attach: run `fy job attach a1b2c3d4e5f6` as a background Bash',
        '- `tests` (id 0f0f0f0f0f0f, running 20 s): re-attach: run `fy job attach 0f0f0f0f0f0f` as a background Bash',
      ].join('\n'),
    );
  });

  it('should say hours for a long job, and "for some time" when its start cannot be read', () => {
    should(keptJobsSection([job({ startedAt: '2026-12-19T15:10:00.000Z' })], NOW_MS)).containEql('running 5 h');
    should(keptJobsSection([job({ startedAt: 'garbled' })], NOW_MS)).containEql('running for some time');
  });

  it('should list nothing for a job that ended: the keeper’s own backstop tells the ferret once', () => {
    should(
      keptJobsSection([job({ state: 'exited', exitCode: 0, unreported: true }), job({ state: 'lost' })], NOW_MS),
    ).be.undefined();
    should(keptJobsSection([], NOW_MS)).be.undefined();
  });
});

describe('the focus brief with jobs', () => {
  it('should carry the jobs section just before the line that tells the ferret to carry on', () => {
    // Act
    const text = focusTaskBrief({ ...focus(), jobs: 'Your jobs\n\n- `x`' });

    // Assert
    should(text).containEql('\n\nYour jobs\n\n- `x`\n\nCarry on with &F1');
    should(wardenResumeMessage('resume', 'it died.', { ...focus(), jobs: 'Your jobs' })).containEql('Your jobs');
  });

  it('should be the same brief as before when there are no jobs', () => {
    should(focusTaskBrief(focus())).not.containEql('Your jobs');
  });
});
