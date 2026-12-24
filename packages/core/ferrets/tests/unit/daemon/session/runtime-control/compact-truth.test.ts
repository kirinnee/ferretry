import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretHarness } from '../../../../../contract/index.ts';
import type { RuntimeControlRequest } from '../../../../../daemon/lib/protocol/session.ts';
import { ferretRuntimePane } from '../../../../../daemon/lib/session/runtime-control/ferret-control.ts';
import {
  COMPACT_ALREADY_RUNNING,
  COMPACT_UNSURE,
  NOTHING_TO_COMPACT_REASON,
  readCompactScreen,
} from '../../../../../daemon/lib/session/runtime-control/compact-screen.ts';
import {
  SessionRuntimeControlService,
  type SessionRuntimeControlPorts,
} from '../../../../../daemon/lib/session/runtime-control/service.ts';
import {
  CommandNotProvedError,
  type RuntimePane,
  type RuntimePaneObservation,
  SessionRuntimeError,
} from '../../../../../daemon/lib/session/runtime-control/types.ts';
import type { InjectionOutcome } from '../../../../../daemon/lib/session/peers/tmux-lifecycle.ts';
import { HarnessQuirkService } from './harness-fixture/service.ts';
import type { CodexPickerCleanup } from './harness-fixture/cleanup.ts';
import { harnessCatalogs } from './harness-fixture/catalogs.ts';
import {
  CLAUDE_VIEW,
  CODEX_VIEW,
  catalogCache,
  FakeAccounts,
  FakePickerTransport,
  FakeRuntimeInjector,
  FakeRuntimeRepository,
  FakeSessionEffectLedger,
  NOW,
  RecordingSerial,
} from './support.ts';

/**
 * A `/compact` is judged by what the program shows about the COMPACTION, never by the delivery's turn-or-command label.
 *
 * Measured on Claude Code 2.1.353 (six of six real runs, base 5cce1676b3): the app's Compact answered
 * `500 "the harness consumed /compact as a model turn instead of a native runtime control"`, and 15 to 30 s later the
 * compaction boundary stood in the transcript. The compaction's own status line looked like a started turn. The frames
 * below are that status line as the programs draw it; the refusal sentences are the strings of the 2.1.353 binary.
 */

const COMPACT: RuntimeControlRequest = { action: 'compact' };

const CLAUDE_IDLE = [
  '● Larkin Hoses is cheaper per metre. It is on your agenda.',
  '',
  '✻ Sautéed for 0s · done 10:46 PM',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ ',
  '────────────────────────────────────────────────────────────────────────────────',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');

const CLAUDE_COMPACTING = [
  '● You are welcome.',
  '',
  '✢ Compacting conversation… (7s · ↓ 1.2k tokens)',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ ',
  '────────────────────────────────────────────────────────────────────────────────',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
].join('\n');

const CLAUDE_MID_TURN = [
  '● Reading offers.md',
  '',
  '✻ Cogitating… (4s · ↓ 310 tokens · esc to interrupt)',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ ',
  '────────────────────────────────────────────────────────────────────────────────',
].join('\n');

const CLAUDE_TOO_SHORT = [
  '❯ /compact',
  '  ⎿  Not enough messages to compact.',
  '',
  '────────────────────────────────────────────────────────────────────────────────',
  '❯ ',
  '────────────────────────────────────────────────────────────────────────────────',
].join('\n');

const CODEX_COMPACTING = [
  '• Working on it',
  '',
  '• Compacting (3s • Esc to interrupt)',
  '',
  '› ',
  '  gpt-6.1 high',
].join('\n');
const CODEX_IDLE = ['• Done.', '', '› ', '  gpt-6.1 high'].join('\n');

/** A pane that answers one observation per read, then the last one for ever. */
class ScriptedPane implements RuntimePane {
  readonly stopped: string[] = [];
  reads = 0;
  constructor(private readonly observations: readonly RuntimePaneObservation[]) {}

  async state(): Promise<RuntimePaneObservation> {
    const answer = this.observations[Math.min(this.reads, this.observations.length - 1)];
    this.reads += 1;
    return answer as RuntimePaneObservation;
  }

  async stop(tmuxSession: string): Promise<void> {
    this.stopped.push(tmuxSession);
  }
}

const idle = (visible: string): RuntimePaneObservation => ({ alive: true, dead: false, promptReady: true, visible });
const working = (visible: string): RuntimePaneObservation => ({
  alive: true,
  dead: false,
  promptReady: false,
  visible,
});

const cleanup = { dismiss: async () => ({ kind: 'settled' }) } as unknown as CodexPickerCleanup;

function subjectWith(options: {
  readonly harness?: 'claude' | 'codex';
  readonly panes: readonly RuntimePaneObservation[];
  readonly delivery?: InjectionOutcome | Error;
}) {
  const repository = new FakeRuntimeRepository({ views: [options.harness === 'codex' ? CODEX_VIEW() : CLAUDE_VIEW()] });
  const pane = new ScriptedPane(options.panes);
  const injector = new FakeRuntimeInjector(options.delivery ?? 'handled-local');
  const effects = new FakeSessionEffectLedger();
  const ports: SessionRuntimeControlPorts = {
    repository,
    effects,
    pane,
    injector,
    picker: () => new FakePickerTransport(),
    harness: new HarnessQuirkService(cleanup, 'fy'),
    accounts: new FakeAccounts() as SessionRuntimeControlPorts['accounts'],
    catalog: catalogCache(async () => []),
    serial: new RecordingSerial(),
    sleeper: { sleep: async () => undefined },
    clock: { now: () => NOW },
    catalogs: harnessCatalogs,
    clientName: 'fy',
  };
  return { subject: new SessionRuntimeControlService(ports), repository, pane, injector };
}

const refusal = async (work: Promise<unknown>): Promise<SessionRuntimeError> => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof SessionRuntimeError)) throw new Error(`expected a runtime refusal, got ${String(error)}`);
  return error;
};

describe('Compact on Claude Code', () => {
  it('should say yes when the program drew its own compaction line, which the delivery calls a started turn', async () => {
    // Arrange: the measured fault — idle prompt, then the compaction spinner after Enter.
    const { subject, injector, repository } = subjectWith({
      panes: [idle(CLAUDE_IDLE), working(CLAUDE_COMPACTING)],
      delivery: 'turn-started',
    });

    // Act
    await subject.control('s1', COMPACT, 'req-1');

    // Assert: typed once, journalled as the command it is.
    should(injector.delivered).deepEqual([['fy-s1', '/compact']]);
    should(repository.calls).match([{ kind: 'journal', event: 'control.session_command' }]);
  });

  it('should wait a few looks for a compaction line that is a moment from being drawn', async () => {
    const { subject, pane } = subjectWith({
      panes: [idle(CLAUDE_IDLE), idle(CLAUDE_IDLE), idle(CLAUDE_IDLE), working(CLAUDE_COMPACTING)],
      delivery: 'turn-started',
    });

    await subject.control('s1', COMPACT, 'req-1');

    should(pane.reads).equal(4);
  });

  it('should answer a replay of a request that worked from the ledger and type nothing again', async () => {
    const { subject, injector } = subjectWith({
      panes: [idle(CLAUDE_IDLE), working(CLAUDE_COMPACTING)],
      delivery: 'turn-started',
    });
    await subject.control('s1', COMPACT, 'req-1');

    await subject.control('s1', COMPACT, 'req-1');

    should(injector.delivered).have.length(1);
  });

  it('should NOT say failed when nothing proves it: it says to look, and never types a second /compact on that id', async () => {
    // Arrange: the text was taken as something, and no compaction line was ever seen.
    const { subject, injector } = subjectWith({ panes: [idle(CLAUDE_IDLE)], delivery: 'turn-started' });

    // Act
    const first = await refusal(subject.control('s1', COMPACT, 'req-1'));
    const retry = await refusal(subject.control('s1', COMPACT, 'req-1'));

    // Assert
    should(first).match({ failure: 'unsettled', message: COMPACT_UNSURE });
    should(first.message).not.match(/fail/iu);
    should(retry).match({ failure: 'unsettled' });
    should(injector.delivered).have.length(1);
  });

  it('should say the same sentence when the text was typed and never proved (the slash menu was still open)', async () => {
    const { subject, injector } = subjectWith({
      panes: [idle(CLAUDE_IDLE)],
      delivery: new CommandNotProvedError(
        'the command could not be typed (it may have reached the pane but was not proved to)',
      ),
    });

    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

    should(failure).match({ failure: 'unsettled', message: COMPACT_UNSURE });
    should(injector.delivered).have.length(1);
  });

  it('should still say failed, in the harness own words, when the typing was refused outright', async () => {
    const { subject } = subjectWith({
      panes: [idle(CLAUDE_IDLE)],
      delivery: new Error('the command could not be typed (refused: composer_occupied)'),
    });

    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

    should(failure).match({ failure: 'failed', message: /composer_occupied/u });
  });

  it('should say so when the pane is gone right after the text was typed', async () => {
    const { subject } = subjectWith({
      panes: [idle(CLAUDE_IDLE), { alive: true, dead: true, promptReady: false, visible: '' }],
      delivery: 'turn-started',
    });

    should(await refusal(subject.control('s1', COMPACT, 'req-1'))).match({
      failure: 'failed',
      message: /harness exited/u,
    });
  });

  it('should refuse in plain words when the program says there is too little to compact', async () => {
    // The program took the text as its own command (`handled-local`) and printed its refusal.
    const { subject, repository } = subjectWith({
      panes: [idle(CLAUDE_IDLE), idle(CLAUDE_TOO_SHORT)],
      delivery: 'handled-local',
    });

    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

    should(failure).match({ failure: 'refused', message: NOTHING_TO_COMPACT_REASON });
    should(repository.calls).be.empty();
  });

  it('should keep saying yes for a program that took the text and drew nothing we know', async () => {
    // Right after another compaction, or any quiet local result: as before.
    const { subject } = subjectWith({ panes: [idle(CLAUDE_IDLE)], delivery: 'handled-local' });

    await subject.control('s1', COMPACT, 'req-1');
  });

  it('should send no second /compact while one is running: a press is told so before anything is typed', async () => {
    // Arrange: the pane is mid-compaction.
    const { subject, injector, repository } = subjectWith({ panes: [working(CLAUDE_COMPACTING)] });

    // Act
    const failure = await refusal(subject.control('s1', COMPACT, 'req-2'));

    // Assert
    should(failure).match({ failure: 'busy', message: COMPACT_ALREADY_RUNNING });
    should(injector.delivered).be.empty();
    should(repository.calls).be.empty();
  });

  it('should keep telling a person to wait for the end of a turn, not call it a compaction', async () => {
    const { subject, injector } = subjectWith({ panes: [working(CLAUDE_MID_TURN)] });

    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

    should(failure).match({ failure: 'busy', message: /idle prompt/u });
    should(injector.delivered).be.empty();
  });
});

describe('Compact on Codex', () => {
  it('should say yes when Codex draws its own Compacting line', async () => {
    const { subject, injector } = subjectWith({
      harness: 'codex',
      panes: [idle(CODEX_IDLE), working(CODEX_COMPACTING)],
      delivery: 'turn-started',
    });

    await subject.control('s1', COMPACT, 'req-1');

    should(injector.delivered).deepEqual([['fy-s1', '/compact']]);
  });

  it('should send no second /compact while Codex is compacting', async () => {
    const { subject, injector } = subjectWith({ harness: 'codex', panes: [working(CODEX_COMPACTING)] });

    should(await refusal(subject.control('s1', COMPACT, 'req-2'))).match({
      failure: 'busy',
      message: COMPACT_ALREADY_RUNNING,
    });
    should(injector.delivered).be.empty();
  });

  it('should not call a turn that never shows a compaction failed', async () => {
    const { subject } = subjectWith({ harness: 'codex', panes: [idle(CODEX_IDLE)], delivery: 'turn-started' });

    should(await refusal(subject.control('s1', COMPACT, 'req-1'))).match({
      failure: 'unsettled',
      message: COMPACT_UNSURE,
    });
  });
});

describe('a model switch behaves exactly as before', () => {
  it('should still refuse a native command the harness read as a model turn, with the same sentence', async () => {
    const { subject } = subjectWith({
      panes: [idle(CLAUDE_IDLE), working(CLAUDE_COMPACTING)],
      delivery: 'turn-started',
    });

    // Even with a compaction line on screen, an effort change is judged only by the delivery's label.
    should(await refusal(subject.control('s1', { action: 'effort', effort: 'high' }, 'req-1'))).match({
      failure: 'failed',
      message: /as a model turn instead of a native runtime control/u,
    });
  });
});

describe('reading a compaction off a screen', () => {
  it.each([
    ['Claude status line', '✢ Compacting conversation… (7m 14s · ↓ 37.4k tokens)', 'running'],
    ['Claude status line, ASCII dots', '* Compacting conversation... (3s)', 'running'],
    ['Codex status line', '• Compacting (3s • Esc to interrupt)', 'running'],
    ['an idle screen', CLAUDE_IDLE, 'unknown'],
    ['a prose mention', '● I will tell you that Compacting conversation… is what it prints.', 'unknown'],
    ['a prose mention of the refusal', '● It prints Not enough messages to compact. when it is short.', 'unknown'],
  ] as const)('should read %s as %s', (_name, screen, kind) => {
    should(readCompactScreen(screen).kind).equal(kind);
  });

  it.each([
    ['⎿  Not enough messages to compact.', NOTHING_TO_COMPACT_REASON],
    ['Error: Not enough messages to compact.', NOTHING_TO_COMPACT_REASON],
    ['  ⎿  No messages to compact', NOTHING_TO_COMPACT_REASON],
    ['⎿  Compaction canceled.', 'The harness says: Compaction canceled.'],
    [
      '⎿  Error: Compaction failed: the request timed out',
      'The harness says: Compaction failed: the request timed out.',
    ],
  ] as const)('should read the line %j as a refusal in plain words', (line, reason) => {
    const screen = `● some reply\n${line}\n\n❯ \n`;
    should(readCompactScreen(screen)).deepEqual({ kind: 'refused', reason });
  });

  it('should read no screen as nothing known', () => {
    should(readCompactScreen(undefined)).deepEqual({ kind: 'unknown' });
  });

  it('should ignore a refusal that has scrolled far above the composer', () => {
    const screen = `⎿  Not enough messages to compact.\n${'· filler\n'.repeat(20)}❯ \n`;
    should(readCompactScreen(screen).kind).equal('unknown');
  });
});

describe('a ferret pane as /compact reaches it', () => {
  const seam = (deliver: () => unknown, visible: string): FerretHarness =>
    ({
      deliver: async () => deliver(),
      form: {
        capture: async () => ({
          ok: true as const,
          value: { alive: true, dead: false, history: '', visible, promptReady: true, activeWork: false },
        }),
      },
    }) as unknown as FerretHarness;

  it('should carry what the pane shows, so the service can read the compaction', async () => {
    const pane = ferretRuntimePane(
      seam(() => ({ ok: true, value: 'turn-started' }), CLAUDE_COMPACTING),
      async () => {},
    );

    const frame = await pane.observe();

    should(frame.visible).equal(CLAUDE_COMPACTING);
  });

  it('should tell a typed-and-unproved command from a refused one', async () => {
    const unproved = ferretRuntimePane(
      seam(() => ({ ok: false, error: { unconfirmed: true } }), ''),
      async () => {},
    );
    const refused = ferretRuntimePane(
      seam(() => ({ ok: false, error: { refused: 'composer_occupied' } }), ''),
      async () => {},
    );

    const first = await unproved.command('/compact').catch((error: unknown) => error);
    const second = await refused.command('/compact').catch((error: unknown) => error);

    should(first).be.instanceOf(CommandNotProvedError);
    should(second).not.be.instanceOf(CommandNotProvedError);
    should(String(second)).match(/refused: composer_occupied/u);
  });
});
