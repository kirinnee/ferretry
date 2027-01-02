import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import {
  classifySubmit,
  composerLanding,
  composerState,
  type DeliveryFrame,
  draftBlockingReadiness,
  frameCursor,
  harnessExitReason,
  landingDeadlineMs,
  MAX_STARTUP_DIALOG_ATTEMPTS,
  nextReadinessStep,
  occupiedComposer,
  paneResponded,
  startupSettleStep,
} from '../../../../daemon/lib/tmux/delivery.ts';
import {
  codexUpdateAction,
  devChannelsAction,
  modelSwitchAction,
  switchConfirmShown,
  switchOnScreen,
  resumeMenuAction,
  type StartupDialogAction,
  startupDialogAction,
} from '../../../../daemon/lib/tmux/startup.ts';
import { composerContains } from '../../../../daemon/lib/tmux/composer-screen.ts';
import {
  composerEvidence,
  composerHolds,
  composerTransport,
  landingEvidence,
  PASTE_TRANSPORT_CHARS,
} from '../../../../daemon/lib/tmux/composer.ts';
import { paneShowsOpenPicker } from '../../../../daemon/lib/tmux/picker-screen.ts';
import { paneShowsStartupWait, promptIsReady } from '../../../../daemon/lib/tmux/pane.ts';

const IDLE: DeliveryFrame = { alive: true, dead: false, promptReady: true, visible: '> ' };
const noAttempts = new Map<StartupDialogAction['kind'], number>();

function modal(...lines: string[]): DeliveryFrame {
  return { alive: true, dead: false, promptReady: false, visible: lines.join('\n') };
}

describe('startup dialogs', () => {
  it('should take the affirmative row of every trust-style dialog it recognises', () => {
    // Arrange — each dialog with its cursor somewhere other than the row we want.
    const dialogs = {
      codexTrust: 'Do you trust the contents of this directory?\n  1. Yes, proceed\n❯ 2. No, exit',
      claudeTrust:
        'Quick safety check: is this a project you created or one you trust?\n  1. Yes, I trust this folder\n❯ 2. No',
      permissionBypass: 'Bypass permissions?\n  1. Yes, I accept\n❯ 2. No, exit',
      apiKey: 'Do you want to use this API key?\n  1. Yes, use it\n❯ 2. No',
    };

    // Act
    const actual = Object.fromEntries(Object.entries(dialogs).map(([name, pane]) => [name, startupDialogAction(pane)]));

    // Assert — one Up from row 2 to row 1, then Enter.
    should(actual).deepEqual({
      codexTrust: { kind: 'codex-trust', keys: ['Up', 'Enter'] },
      claudeTrust: { kind: 'claude-trust', keys: ['Up', 'Enter'] },
      permissionBypass: { kind: 'permission-bypass', keys: ['Up', 'Enter'] },
      apiKey: { kind: 'api-key', keys: ['Up', 'Enter'] },
    });
  });

  it('should answer the auto-mode dialog NO, the answer that keeps the mode its owner chose', () => {
    // Arrange — the dialog draws its rows without numbers; the cursor may sit on either.
    const dialog = (cursorOnYes: boolean) =>
      [
        ' Make auto mode your default permission mode?',
        '',
        `   ${cursorOnYes ? '❯' : ' '} Yes, set auto mode as my default permission mode`,
        `   ${cursorOnYes ? ' ' : '❯'} No, keep bypass permissions`,
      ].join('\n');

    // Act
    const actual = [startupDialogAction(dialog(true)), startupDialogAction(dialog(false))];

    // Assert — never Yes: that would rewrite the account's own default mode.
    should(actual).deepEqual([
      { kind: 'auto-default-nudge', keys: ['Down', 'Enter'] },
      { kind: 'auto-default-nudge', keys: ['Enter'] },
    ]);
  });

  it('should not guess at the auto-mode dialog when no cursor is drawn', () => {
    // Arrange — Enter there submits whatever is highlighted, which may be Yes.
    const pane = [
      'Make auto mode your default permission mode?',
      '  Yes, set auto mode as my default permission mode',
      '  No, keep auto mode',
    ].join('\n');

    // Act / Assert
    should(startupDialogAction(pane)).be.undefined();
  });

  it('should press Enter on the theme picker, where every row is an acceptable answer', () => {
    // Act
    const actual = [
      startupDialogAction(
        [
          " Let's get started.",
          '',
          ' Choose the text style that looks best with your terminal',
          ' To change this later, run /theme',
          '',
          ' ❯ 1. Dark mode ✔',
          '   2. Light mode',
        ].join('\n'),
      ),
      startupDialogAction(['Select theme', '❯ 1. Dark mode', '  2. Light mode'].join('\n')),
    ];

    // Assert
    should(actual).deepEqual([
      { kind: 'onboarding', keys: ['Enter'] },
      { kind: 'onboarding', keys: ['Enter'] },
    ]);
  });

  it('3449 r1: should press nothing for the theme picker’s words read off a transcript, or with no choice drawn', () => {
    // Act
    const actual = [
      // The agent quoting the heading, over an idle composer.
      startupDialogAction(
        ['● Choose the text style that looks best with your terminal, it said.', '────', '❯ ', '────'].join('\n'),
      ),
      // The heading with no choice the cursor sits on.
      startupDialogAction('Choose the text style that looks best'),
    ];

    // Assert — a question asking in those words is held before this is read (the readiness test below).
    should(actual).deepEqual([undefined, undefined]);
  });

  it('3449 r1: should wait, pressing no startup key, at an open question form whatever startup words it shows', () => {
    // Arrange
    const visible = [
      'Choose the text style for the banner?',
      '❯ 1. Bold',
      '  2. Italic',
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ].join('\n');

    // Act
    const step = nextReadinessStep(
      { alive: true, dead: false, visible, promptReady: true } as unknown as DeliveryFrame,
      new Map(),
    );

    // Assert
    should(step).deepEqual({ kind: 'wait' });
  });

  it('should choose the configured resume row and never the one that changes the account', () => {
    // Arrange
    const gate = [
      'This session is 2h 45m old and 382k tokens.',
      '❯ 1. Resume from summary (recommended)',
      '  2. Resume full session as-is',
      "  3. Don't ask me again",
    ].join('\n');

    // Act
    const actual = {
      full: resumeMenuAction(gate, 'full'),
      summary: resumeMenuAction(gate, 'summary'),
      viaDefault: startupDialogAction(gate),
      notAGate: resumeMenuAction('Resume from summary only', 'full'),
    };

    // Assert
    should(actual).deepEqual({
      full: { kind: 'resume-menu', keys: ['Down', 'Enter'] },
      summary: { kind: 'resume-menu', keys: ['Enter'] },
      viaDefault: { kind: 'resume-menu', keys: ['Down', 'Enter'] },
      notAGate: undefined,
    });
  });

  it('should refuse rather than guess when the rows do not say which one is selected', () => {
    // Arrange — no cursor mark anywhere, and the row we want is not the first.
    const unmarked = 'Do you trust the contents of this directory?\n  1. No, exit\n  2. Yes, proceed';
    const unmarkedFirst = 'Do you trust the contents of this directory?\n  1. Yes, proceed\n  2. No, exit';
    const gateWithoutRows = 'Resume from summary\nResume full session as-is';

    // Act
    const actual = {
      unmarked: startupDialogAction(unmarked),
      // The harness highlights its first row by default, so the row we want is the row it has.
      unmarkedFirst: startupDialogAction(unmarkedFirst),
      noAffirmative: startupDialogAction('Do you trust the files?\n❯ 1. Maybe\n  2. Later'),
      gateWithoutRows: resumeMenuAction(gateWithoutRows, 'full'),
      notADialog: startupDialogAction('> '),
    };

    // Assert
    should(actual).deepEqual({
      unmarked: undefined,
      unmarkedFirst: { kind: 'codex-trust', keys: ['Enter'] },
      noAffirmative: undefined,
      gateWithoutRows: undefined,
      notADialog: undefined,
    });
  });
});

describe('codex folder trust screen (0.156+)', () => {
  const frame = (name: string): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/harness-dialogs', `${name}.txt`), 'utf8');

  it('should trust the launch folder the fixed layer already trusts, with the cursor on its row', () => {
    // Act
    const actual = startupDialogAction(frame('codex-0.163.0-directory-trust'));

    // Assert
    should(actual).deepEqual({ kind: 'codex-trust', keys: ['Enter'] });
  });

  it('should leave a yes that would trust the whole repository to a person, on either screen', () => {
    // Arrange — the same note on the 0.145.0 question.
    const older = [
      '> You are in /home/dev/project/sub',
      '',
      '  Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:',
      '  /home/dev/project',
      '',
      '  Do you trust the contents of this directory?',
      '',
      '› 1. Yes, continue',
      '  2. No, quit',
      '',
      '  Press enter to continue',
    ].join('\n');

    // Act
    const actual = [
      startupDialogAction(frame('codex-0.163.0-directory-trust-subdirectory')),
      startupDialogAction(older),
    ];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('should not open an untrusted folder restricted on anybody’s behalf', () => {
    should(startupDialogAction(frame('codex-0.163.0-directory-restricted'))).be.undefined();
  });
});

describe('codex update prompt', () => {
  const frame = (name: string): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/harness-dialogs', `${name}.txt`), 'utf8');
  const UPDATES = ['codex-0.145.0-update', 'codex-0.156.1-update'];

  /** The same prompt with its cursor on row `row`. */
  const cursorOn = (pane: string, row: number): string =>
    pane
      .split('\n')
      .map(line => line.replace(/^(\s*)[›>]\s+(\d)\./u, '$1  $2.'))
      .map(line => line.replace(new RegExp(`^(\\s*)\\s\\s(${row})\\.`, 'u'), '$1› $2.'))
      .join('\n');

  it('should answer Skip on both versions’ prompts: Down to the second row, then Enter', () => {
    // Act
    const actual = UPDATES.map(name => codexUpdateAction(frame(name)));

    // Assert — never "Update now", which runs a package manager, nor "Skip until next version".
    should(actual).deepEqual(UPDATES.map(() => ({ kind: 'codex-update', keys: ['Down', 'Enter'] })));
  });

  it('should be what the startup answer picks for it', () => {
    // Act
    const actual = UPDATES.map(name => startupDialogAction(frame(name)));

    // Assert
    should(actual).deepEqual(UPDATES.map(() => ({ kind: 'codex-update', keys: ['Down', 'Enter'] })));
  });

  it('should press Enter alone when the cursor is already on Skip', () => {
    // Act
    const actual = UPDATES.map(name => codexUpdateAction(cursorOn(frame(name), 2)));

    // Assert
    should(actual).deepEqual(UPDATES.map(() => ({ kind: 'codex-update', keys: ['Enter'] })));
  });

  it('should move Up when the cursor is below Skip', () => {
    // Act
    const actual = codexUpdateAction(cursorOn(frame('codex-0.156.1-update'), 3));

    // Assert
    should(actual).deepEqual({ kind: 'codex-update', keys: ['Up', 'Enter'] });
  });

  it('should answer nothing for any other dialog or a plain prompt', () => {
    // Act
    const actual = [
      codexUpdateAction(frame('codex-0.156.1-hooks-review')),
      codexUpdateAction(frame('codex-0.156.1-sign-in')),
      codexUpdateAction('> '),
    ];

    // Assert
    should(actual).deepEqual([undefined, undefined, undefined]);
  });

  it('should answer nothing when the prompt offers no Skip row', () => {
    // Arrange
    const pane = frame('codex-0.156.1-update').replace('  2. Skip\n', '').replace('3. Skip until', '2. Skip until');

    // Act
    const actual = [codexUpdateAction(pane), startupDialogAction(pane)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('should leave an update-shaped dialog of Claude alone', () => {
    // Arrange
    const pane = [
      '─'.repeat(40),
      '  Update available · 2.1.281 → 2.2.0',
      '',
      '❯ 1. Update now',
      '  2. Skip',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');

    // Act
    const actual = [codexUpdateAction(pane), startupDialogAction(pane)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });
});

describe('composer evidence', () => {
  it('should count the payload probe rather than merely finding it somewhere on screen', () => {
    // Arrange — `continue` is routinely already in the transcript.
    const frame = 'the agent said continue earlier\n> continue';

    // Act
    const actual = {
      twice: composerEvidence(frame, 'continue').chars,
      wrapped: composerEvidence('> cont\n  inue', 'continue').chars,
      emptyProbe: composerEvidence(frame, '   ').chars,
    };

    // Assert
    should(actual).deepEqual({ twice: 2, wrapped: 1, emptyProbe: 0 });
  });

  it('should recognise every collapsed-paste placeholder both harnesses render', () => {
    // Arrange
    const frame = '> [Pasted text #2 +16 lines] [Image #1] [Pasted Content] [Audio #1] [...Truncated text here]';

    // Act
    const actual = composerEvidence(frame, 'anything at all');

    // Assert
    should(actual).deepEqual({ chars: 0, placeholders: 5, maxPlaceholderIndex: 2 });
  });

  it('should prefer a new placeholder over a character echo, and report nothing when neither moved', () => {
    // Arrange
    const none = { chars: 0, placeholders: 0, maxPlaceholderIndex: 0 };

    // Act
    const actual = {
      newPlaceholder: landingEvidence(none, { chars: 0, placeholders: 1, maxPlaceholderIndex: 1 }),
      // A second paste of the same size: the count is unchanged but its counter climbed.
      higherCounter: landingEvidence(
        { chars: 0, placeholders: 1, maxPlaceholderIndex: 1 },
        { chars: 0, placeholders: 1, maxPlaceholderIndex: 2 },
      ),
      newChars: landingEvidence(none, { chars: 1, placeholders: 0, maxPlaceholderIndex: 0 }),
      nothing: landingEvidence(none, none),
    };

    // Assert
    should(actual).deepEqual({
      newPlaceholder: 'placeholder',
      higherCounter: 'placeholder',
      newChars: 'chars',
      nothing: undefined,
    });
  });

  it('should look for the display form that proved the landing, not the other one', () => {
    // Act
    const actual = {
      charsHeld: composerHolds('> continue', 'continue', 'chars'),
      charsGone: composerHolds('> ', 'continue', 'chars'),
      placeholderHeld: composerHolds('> [Pasted text #1 +9 lines]', 'a\nb', 'placeholder'),
      // The characters are on screen, but a placeholder delivery is not proved by them.
      placeholderGone: composerHolds('> a b', 'a\nb', 'placeholder'),
    };

    // Assert
    should(actual).deepEqual({ charsHeld: true, charsGone: false, placeholderHeld: true, placeholderGone: false });
  });

  it('should paste anything multi-line or long and type everything else', () => {
    // Act
    const actual = {
      short: composerTransport('continue'),
      multiline: composerTransport('do this\nthen that'),
      long: composerTransport('x'.repeat(PASTE_TRANSPORT_CHARS + 1)),
      atTheBound: composerTransport('x'.repeat(PASTE_TRANSPORT_CHARS)),
    };

    // Assert
    should(actual).deepEqual({ short: 'literal', multiline: 'paste', long: 'paste', atTheBound: 'literal' });
  });

  it('should recognise every Codex picker, including the QUICK one a partial copy of the titles missed', () => {
    // THE THIRD ENTRY IS THE DEFECT THIS REPLACED. `/model` opens the quick picker, whose title is
    // exactly `Select Model`, and the local regex here knew only two of the five titles — so the
    // commonest outcome of the commonest runtime control classified as a started turn and the driver
    // refused every targeted Codex switch.
    // Act
    const actual = [
      paneShowsOpenPicker(['Select Model and Effort', '  1. gpt-5.6-codex'].join('\n')),
      paneShowsOpenPicker(['Select Reasoning Level for gpt-9-codex-unreleased', '  1. Low'].join('\n')),
      paneShowsOpenPicker(['Select Model', '  1. gpt-5.6-codex', '  2. All models'].join('\n')),
      paneShowsOpenPicker('> /model'),
    ];

    // Assert
    should(actual).deepEqual([true, true, true, false]);
  });

  it('should refuse a picker that has scrolled into history behind a live composer', () => {
    // A bare title match fires on any frame that MENTIONS a picker, including one already closed —
    // and `classifySubmit` reads that as "the first Enter was consumed", so a second Enter would be
    // sent into whatever now has focus. Deriving it from the parser keeps the composer-below-title
    // rule, which is the only thing that tells an open modal from its own scrollback.
    // Act
    const actual = paneShowsOpenPicker(['Select Model', '  1. gpt-5.6-codex', '> '].join('\n'));

    // Assert
    should(actual).equal(false);
  });

  it('should call a submitted /model handled-local once the quick picker is up', () => {
    // The end the defect actually broke: delivery classifying the pane the driver then preflights.
    // Arrange
    const picker: DeliveryFrame = {
      alive: true,
      dead: false,
      promptReady: false,
      visible: ['Select Model', '  1. gpt-5.6-codex', '  2. All models'].join('\n'),
    };

    // Act
    const actual = classifySubmit(picker, '/model', 'chars');

    // Assert
    should(actual).deepEqual({ kind: 'delivered', outcome: 'handled-local' });
  });
});

describe('readiness steps', () => {
  it('should report a prompt as ready and a booting pane as worth waiting for', () => {
    // Act
    const actual = [
      nextReadinessStep(IDLE, noAttempts),
      nextReadinessStep({ ...IDLE, promptReady: false, visible: 'Loading model…' }, noAttempts),
    ];

    // Assert
    should(actual).deepEqual([{ kind: 'ready' }, { kind: 'wait' }]);
  });

  it('should answer a dialog before it ever looks at readiness', () => {
    // Arrange — the modal renders a prompt line, so `promptReady` alone would say ready.
    const frame = modal('Do you trust the files?', '❯ 1. Yes, proceed', '  2. No, exit');

    // Act
    const actual = nextReadinessStep({ ...frame, promptReady: true }, noAttempts);

    // Assert
    should(actual).deepEqual({ kind: 'answer_dialog', action: { kind: 'claude-trust', keys: ['Enter'] }, attempt: 1 });
  });

  it('should stop once one kind of dialog has swallowed its whole budget', () => {
    // Arrange
    const frame = modal('Do you trust the files?', '❯ 1. Yes, proceed', '  2. No, exit');
    const spent = new Map<StartupDialogAction['kind'], number>([['claude-trust', MAX_STARTUP_DIALOG_ATTEMPTS]]);

    // Act
    const actual = nextReadinessStep(frame, spent);

    // Assert
    should(actual).deepEqual({
      kind: 'stuck',
      reason: `the claude-trust dialog did not close after ${MAX_STARTUP_DIALOG_ATTEMPTS} attempts`,
    });
  });

  it('should report an exited pane before reasoning about anything it is showing', () => {
    // Act
    const actual = [
      nextReadinessStep({ ...IDLE, alive: false, visible: '' }, noAttempts),
      nextReadinessStep({ ...IDLE, dead: true, exitCode: 137, visible: '' }, noAttempts),
    ];

    // Assert
    should(actual).deepEqual([
      { kind: 'exited', reason: 'the interactive harness exited; tmux reported no exit code' },
      { kind: 'exited', reason: 'the interactive harness exited (137)' },
    ]);
  });
});

describe('harness exit reason', () => {
  it('should quote the last lines a dead pane printed, so the card says why it exited', () => {
    // Arrange
    const frame: DeliveryFrame = {
      ...IDLE,
      dead: true,
      exitCode: 2,
      visible: [
        'booting',
        '',
        'ferretry: ANTHROPIC_AUTH_TOKEN is not set — run: fy secret set DEEPSEEK_KEY',
        '\u001b[31merror:\u001b[0m unknown option',
        '',
        'Pane is dead (status 2, Tue Oct 20 10:15:03 2026)',
        '',
      ].join('\n'),
    };

    // Act
    const actual = nextReadinessStep(frame, noAttempts);

    // Assert
    should(actual).deepEqual({
      kind: 'exited',
      reason:
        'the interactive harness exited (2): its last output was "booting / ferretry: ANTHROPIC_AUTH_TOKEN is not set — run: fy secret set DEEPSEEK_KEY / error: unknown option"',
    });
  });

  it('should keep only the end of a runaway line and say nothing when the pane printed nothing', () => {
    // Act
    const actual = [
      harnessExitReason({ exitCode: 1, visible: `${'a'.repeat(400)}b` }),
      harnessExitReason({ visible: '\n  \n' }),
      // tmux redraws a dead pane's screen; what the process printed last survives in the scrollback.
      harnessExitReason({
        exitCode: 2,
        visible: 'Pane is dead (status 2)',
        history: 'err-line\nPane is dead (status 2)',
      }),
      harnessExitReason({ exitCode: 2, visible: 'on screen', history: ' \n' }),
    ];

    // Assert
    should(actual).deepEqual([
      `the interactive harness exited (1): its last output was "…${'a'.repeat(299)}b"`,
      'the interactive harness exited; tmux reported no exit code',
      'the interactive harness exited (2): its last output was "err-line"',
      'the interactive harness exited (2): its last output was "on screen"',
    ]);
  });
});

describe('submit classification', () => {
  it('should treat a turn, a dead pane, and an empty prompt as delivered', () => {
    // Act
    const actual = {
      working: classifySubmit(
        { ...IDLE, promptReady: false, visible: '✻ Thinking… (2s · ⚒ 1k tokens)' },
        'go',
        'chars',
      ),
      gone: classifySubmit({ ...IDLE, alive: false }, 'go', 'chars'),
      backAtPrompt: classifySubmit(IDLE, 'go', 'chars'),
      // Not idle, not working, and the payload is no longer on screen: it was consumed.
      consumed: classifySubmit({ ...IDLE, promptReady: false, visible: 'some local output' }, 'go', 'chars'),
    };

    // Assert
    should(actual).deepEqual({
      working: { kind: 'delivered', outcome: 'turn-started' },
      gone: { kind: 'delivered', outcome: 'turn-started' },
      backAtPrompt: { kind: 'delivered', outcome: 'handled-local' },
      consumed: { kind: 'delivered', outcome: 'turn-started' },
    });
  });

  it('should call a model selector delivered rather than pressing Enter into it again', () => {
    // Arrange — the frame still echoes `/model`, which the character probe cannot tell from a
    // composer that still holds it.
    const frame: DeliveryFrame = {
      alive: true,
      dead: false,
      promptReady: false,
      visible: '› /model\nSelect Model and Effort\n  1. gpt-5-codex',
    };

    // Act
    const actual = classifySubmit(frame, '/model', 'chars');

    // Assert
    should(actual).deepEqual({ kind: 'delivered', outcome: 'handled-local' });
  });

  it('should report a payload still sitting in the composer as not yet delivered', () => {
    // Act
    const actual = classifySubmit({ ...IDLE, promptReady: false, visible: '> go' }, 'go', 'chars');

    // Assert
    should(actual).deepEqual({ kind: 'holding' });
  });
});

describe('a command of Claude’s that opens a screen where the box was', () => {
  const opened = (name: string): DeliveryFrame => ({
    alive: true,
    dead: false,
    promptReady: false,
    visible: readFileSync(
      join(import.meta.dir, '../../../fixtures/harness-dialogs', `claude-${name}-80.txt`),
      'utf8',
    ),
  });

  it('should be taken with its first Enter: a second one would choose on that screen', () => {
    for (const name of ['cost', 'model', 'mcp', 'tasks', 'login', 'add-dir'].map(each => `2.1.353-panel-${each}`).concat('2.1.327-panel-rewind'))
      should([name, classifySubmit(opened(name), `/${name.split('-panel-')[1]}`, 'chars')]).deepEqual([
        name,
        { kind: 'delivered', outcome: 'handled-local' },
      ]);
  });
});

describe('submit classification read from the composer', () => {
  const capture = (state: string): DeliveryFrame => {
    const dir = join(import.meta.dir, '../../../fixtures/composer');
    const [x, y] = readFileSync(join(dir, `codex-0.156.1-${state}.cursor`), 'utf8')
      .trim()
      .split('|');
    const visible = readFileSync(join(dir, `codex-0.156.1-${state}.txt`), 'utf8');
    return { alive: true, dead: false, promptReady: false, visible, cursorX: Number(x), cursorY: Number(y) };
  };

  it('should hold while a swallowed Enter left the payload in a two-line composer', () => {
    // Real capture: Enter arrived inside Codex's paste-burst window and opened a new line instead.
    should(classifySubmit(capture('idle-typed-newline'), 'fix the flaky testx', 'chars')).deepEqual({
      kind: 'holding',
    });
  });

  it('should call a payload delivered once the composer is back to its placeholder, though it is echoed above', () => {
    // Arrange — `hi` is all over this frame (`› hihello` in history, `anything` in the placeholder),
    // which the whole-frame search read as "still in the composer".
    const frame = capture('idle-empty');

    should(classifySubmit(frame, 'hi', 'chars')).deepEqual({ kind: 'delivered', outcome: 'turn-started' });
  });

  it('should hold a collapsed paste until the composer lets it go', () => {
    const pasted: DeliveryFrame = {
      alive: true,
      dead: false,
      promptReady: false,
      visible: '› [Pasted Content 900 chars]',
      cursorX: 29,
      cursorY: 0,
    };

    should(classifySubmit(pasted, 'z'.repeat(900), 'placeholder')).deepEqual({ kind: 'holding' });
    should(classifySubmit({ ...pasted, visible: '› ' }, 'z'.repeat(900), 'placeholder')).deepEqual({
      kind: 'delivered',
      outcome: 'turn-started',
    });
  });
});

describe('the composer state a fill may type into', () => {
  const POINTER =
    'Read the file /Users/sam/.ferretry/state/sessions/s/turns/turn-026.md now, then carefully follow every ' +
    'instruction inside it. This is your complete task for this turn.';
  const at = (visible: string, cursorX?: number, cursorY?: number): DeliveryFrame => ({
    alive: true,
    dead: false,
    promptReady: false,
    visible,
    ...(cursorX === undefined ? {} : { cursorX, cursorY }),
  });

  it('should be empty for a blank composer and for a placeholder the cursor or its wording proves', () => {
    should(composerState(at('───\n❯ \n───', 2, 1))).deepEqual({ kind: 'empty' });
    should(composerState(at('───\n❯ \n───'))).deepEqual({ kind: 'empty' }, 'nothing drawn is nothing typed');
    should(composerState(at('❯ Try "fix lint errors"', 2, 0))).deepEqual({ kind: 'empty' });
    should(composerState(at('❯ Try "fix lint errors"'))).deepEqual({ kind: 'empty' });
  });

  it('should be input only where the cursor proves the text typed', () => {
    should(composerState(at('❯ my own words', 14, 0))).deepEqual({ kind: 'input', text: 'my own words' });
  });

  it('should be unreadable — never empty — for text no cursor places, or a frame with no composer', () => {
    should(composerState(at('❯ my own words'))).deepEqual({ kind: 'unreadable' });
    should(composerState(at('❯ my own words\n\n\n', 0, 3))).deepEqual({ kind: 'unreadable' });
    // Somebody's draft that merely starts like a suggestion is not one: it runs onto a second row.
    should(composerState(at('❯ Try "this" and then\n  that'))).deepEqual({ kind: 'unreadable' });
    should(composerState(at('Loading model…'))).deepEqual({ kind: 'unreadable' });
  });

  it('should hold a submit while the pointer sits after other text, rather than call it consumed', () => {
    const frame = at(`❯ my question?${POINTER}`, 30, 0);

    should(classifySubmit(frame, POINTER, 'chars')).deepEqual({ kind: 'holding' });
    should(composerContains(`my question?${POINTER}`, POINTER)).be.true();
    should(composerContains('a hint of this', 'hint')).be.false();
    should(composerContains('hint', 'hint')).be.true();
  });
});

describe('tmux delivery — a pane that has not drawn since the keys', () => {
  const frame = (visible: string, cursorX?: number, cursorY?: number): DeliveryFrame => ({
    alive: true,
    dead: false,
    promptReady: true,
    visible,
    ...(cursorX === undefined ? {} : { cursorX }),
    ...(cursorY === undefined ? {} : { cursorY }),
  });

  it('should say a pane responded only when its screen or its cursor moved', () => {
    const before = frame('❯ \n', 2, 0);

    should(paneResponded(before, frame('❯ \n', 2, 0))).be.false('an identical frame is a pane that read nothing yet');
    should(paneResponded(before, frame('❯ hi\n', 4, 0))).be.true();
    should(paneResponded(before, frame('❯ \n', 3, 0))).be.true('the cursor moving is a repaint too');
    should(paneResponded(before, frame('⎿ ticked\n❯ \n', 2, 1))).be.true();
  });

  it('should stretch the landing window with the pane’s own latency, up to the ceiling', () => {
    const window = { windowMs: 6_000, stalledWindowMs: 12_000, settleMs: 2_000 };

    should(landingDeadlineMs(window, undefined)).equal(12_000, 'a pane that drew nothing is waited on longest');
    should(landingDeadlineMs(window, 50)).equal(6_000, 'a prompt pane gets the ordinary window, never less');
    should(landingDeadlineMs(window, 5_000)).equal(7_000, 'a slow one gets settleMs past its first repaint');
    should(landingDeadlineMs(window, 11_500)).equal(12_000, 'and never past the ceiling');
  });
});

describe('tmux delivery — a frame with the ink of its composer', () => {
  const GHOST = '❯ go ahead with all three\n';
  const frame = (composerInk?: 'dim' | 'plain'): DeliveryFrame => ({
    alive: true,
    dead: false,
    promptReady: true,
    visible: GHOST,
    cursorX: 2,
    cursorY: 0,
    ...(composerInk === undefined ? {} : { composerInk }),
  });

  it('should hand the cursor and the ink to the composer reader together', () => {
    should(frameCursor(frame('dim'))).deepEqual({ x: 2, y: 0, ink: 'dim' });
    should(frameCursor(frame())).deepEqual({ x: 2, y: 0, ink: undefined });
  });

  it('should call the dim ghost empty and the plain twin a draft, though the cursor is identical', () => {
    should(composerState(frame('dim'))).deepEqual({ kind: 'empty' });
    should(composerState(frame('plain'))).deepEqual({ kind: 'input', text: 'go ahead with all three' });
    should(occupiedComposer(frame('dim'))).be.undefined();
    should(occupiedComposer(frame('plain'))).equal('go ahead with all three');
  });

  it('should keep reading the cursor when no ink was captured', () => {
    should(composerState(frame())).deepEqual({ kind: 'empty' });
  });

  it('should not take a dim composer that contains the payload as proof it landed', () => {
    // The `hi` bug, by ink: the suggestion holds the words, but nothing was typed.
    should(composerLanding({ ...frame('dim'), visible: '❯ hi\n' }, 'hi', false)).be.undefined();
    should(composerLanding({ ...frame('plain'), visible: '❯ hi\n' }, 'hi', false)).equal('chars');
  });
});

describe('startup dialogs drawn without numbers', () => {
  const fixture = (name: string): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/startup-dialogs', name), 'utf8');

  it('should answer Claude 2.1.281’s folder-trust screen, its first option `No, exit`, with Down, Enter', () => {
    // Arrange — captured from the real screen: `❯ No, exit` selected, `Yes, I trust this folder` below it.
    const pane = fixture('claude-2.1.281-folder-trust.txt');

    // Act
    const actual = startupDialogAction(pane);

    // Assert — never `No, exit`, which would end the session the person asked for.
    should(actual).deepEqual({ kind: 'claude-trust', keys: ['Down', 'Enter'] });
  });

  it('should answer Claude 2.1.281’s API-key screen, `No (recommended)` selected, with Up, Enter', () => {
    should(startupDialogAction(fixture('claude-2.1.281-api-key.txt'))).deepEqual({
      kind: 'api-key',
      keys: ['Up', 'Enter'],
    });
  });

  it('should answer the folder-trust screen as a dialog before it can be mistaken for a draft', () => {
    // Arrange
    const frame: DeliveryFrame = {
      alive: true,
      dead: false,
      promptReady: false,
      visible: fixture('claude-2.1.281-folder-trust.txt'),
      cursorX: 1,
      cursorY: 14,
    };

    // Act
    const step = nextReadinessStep(frame, noAttempts);

    // Assert
    should(step).deepEqual({
      kind: 'answer_dialog',
      action: { kind: 'claude-trust', keys: ['Down', 'Enter'] },
      attempt: 1,
    });
  });

  it('should leave the numbered dialogs exactly as they were', () => {
    should(
      startupDialogAction('Quick safety check: do you trust this folder?\n  1. Yes, I trust this folder\n❯ 2. No'),
    ).deepEqual({
      kind: 'claude-trust',
      keys: ['Up', 'Enter'],
    });
  });

  it('should find no Yes/No row to press in a trust dialog that offers none', () => {
    should(
      startupDialogAction('Quick safety check: is this a project you trust?\n\nPress Enter to continue'),
    ).be.undefined();
  });
});

describe('a peer message pasted into a Claude composer', () => {
  const dir = join(import.meta.dir, '../../../fixtures/composer');
  const [x, y] = readFileSync(join(dir, 'claude-2.1.281-ink-pasted.cursor'), 'utf8').trim().split('|');
  // Real capture: Claude collapsed a 4-line paste into `[Pasted text #2 +4 lines]`.
  const chip: DeliveryFrame = {
    alive: true,
    dead: false,
    promptReady: false,
    visible: readFileSync(join(dir, 'claude-2.1.281-ink-pasted.txt'), 'utf8'),
    cursorX: Number(x),
    cursorY: Number(y),
  };
  const peer =
    '[message from ferret rhett (session mvgt2oz9-04e28935) — not from the owner] To reply: fy send rhett "<reply>"\n' +
    'Build #2 is ready.\n\nTwo files changed:\n- policy.ts';

  it('should send a one-line banner plus a multi-line body as a paste', () => {
    should(composerTransport(peer)).equal('paste');
  });

  it('should accept the collapsed chip as proof the paste landed', () => {
    // The chip hides the text, so it is accepted on its line count: four line breaks here.
    should(peer.split('\n').length - 1).equal(4);
    should(composerLanding(chip, peer, true)).equal('placeholder');
  });

  it('should press Enter again while the chip is still in the composer', () => {
    should(classifySubmit(chip, peer, 'placeholder')).deepEqual({ kind: 'holding' });
  });

  it('should call the paste delivered once the composer is empty again', () => {
    const submitted: DeliveryFrame = { ...chip, visible: '❯ \n', cursorX: 2, cursorY: 0 };

    should(classifySubmit(submitted, peer, 'placeholder')).deepEqual({ kind: 'delivered', outcome: 'turn-started' });
  });
});

describe('a submission Codex 0.166 parks until its startup ends', () => {
  // Real panes from codex-cli 0.166.0 at 80x24: the composer is drawn before startup ends, and a
  // payload submitted then stays drawn in it above `Waiting for startup · esc cancel`.
  const capture = (state: string): DeliveryFrame => {
    const dir = join(import.meta.dir, '../../../fixtures/composer');
    const [x, y] = readFileSync(join(dir, `codex-0.166.0-${state}.cursor`), 'utf8')
      .trim()
      .split('|');
    const visible = readFileSync(join(dir, `codex-0.166.0-${state}.txt`), 'utf8');
    const cursorX = Number(x);
    const cursorY = Number(y);
    return {
      alive: true,
      dead: false,
      promptReady: promptIsReady(visible, cursorY, cursorX),
      visible,
      cursorX,
      cursorY,
    };
  };

  it('should call a parked message delivered, as the turn it becomes, so Enter is never pressed into it again', () => {
    should(classifySubmit(capture('startup-queued-message'), 'say hello', 'chars')).deepEqual({
      kind: 'delivered',
      outcome: 'turn-started',
    });
  });

  it('should call a parked slash command delivered as the TUI’s own, so a picker it opens later is not keyed', () => {
    should(classifySubmit(capture('startup-queued-slash'), '/model', 'chars')).deepEqual({
      kind: 'delivered',
      outcome: 'handled-local',
    });
  });

  it('should hold a draft whose park was cancelled: the same text, no longer taken', () => {
    should(classifySubmit(capture('startup-queued-cancelled'), 'say hello', 'chars')).deepEqual({ kind: 'holding' });
  });

  it('should not count a parked composer as an unsent draft that readiness would wait on forever', () => {
    // The text is drawn in the composer with the cursor after it, which `occupiedComposer` alone calls a draft.
    should(occupiedComposer(capture('startup-queued-message'))).equal('say hello');
    should(draftBlockingReadiness(capture('startup-queued-message'))).be.undefined();
    should(draftBlockingReadiness(capture('startup-queued-slash'))).be.undefined();
    // The same text with the park cancelled is an ordinary draft again.
    should(draftBlockingReadiness(capture('startup-queued-cancelled'))).equal('say hello');
  });

  it('should never read a parked composer as an idle prompt', () => {
    should(capture('startup-queued-message').promptReady).be.false();
    should(capture('startup-queued-slash').promptReady).be.false();
    // The empty composers on either side of the park are ready, as before.
    should(capture('startup-composer').promptReady).be.true();
    should(capture('started-idle').promptReady).be.true();
  });

  it('should keep waiting while the park line is up, and call the harness settled once it clears', () => {
    should(startupSettleStep(capture('startup-queued-message'))).deepEqual({ kind: 'wait' });
    should(startupSettleStep(capture('startup-queued-slash'))).deepEqual({ kind: 'wait' });
    should(startupSettleStep(capture('started-idle'))).deepEqual({ kind: 'settled' });
  });

  it('should settle at once for a harness that never draws the park line, and on the same words only in conversation', () => {
    const claude: DeliveryFrame = { alive: true, dead: false, promptReady: true, visible: '❯ \n  ? for shortcuts' };
    const quoted: DeliveryFrame = {
      ...claude,
      visible: ['• Codex showed:', '  Waiting for startup  · esc cancel', '', '› Ask Codex to do anything', ''].join(
        '\n',
      ),
    };

    should(startupSettleStep(claude)).deepEqual({ kind: 'settled' });
    should(startupSettleStep(quoted)).deepEqual({ kind: 'settled' });
  });

  it('should answer a pane that died during startup with the harness’s own last words, before anything else', () => {
    const died: DeliveryFrame = {
      alive: true,
      dead: true,
      promptReady: false,
      // Whatever the dead pane's screen says, the park line must not be mistaken for a live wait.
      visible: 'Pane is dead\nWaiting for startup  · esc cancel',
      exitCode: 1,
      history: 'Error: account/read failed during TUI bootstrap: workspace routing discovery timed out\n',
    };
    const gone: DeliveryFrame = { alive: false, dead: false, promptReady: false, visible: '' };

    should(startupSettleStep(died)).deepEqual({
      kind: 'exited',
      reason:
        'the interactive harness exited (1): its last output was "Error: account/read failed during TUI bootstrap: workspace routing discovery timed out"',
    });
    should(startupSettleStep(gone)).deepEqual({
      kind: 'exited',
      reason: 'the interactive harness exited; tmux reported no exit code',
    });
  });

  it('should hear the park only from the bottom line, never from the same words in the conversation', () => {
    // Arrange — a transcript ABOUT this screen, with an idle composer below it.
    const quoted = [
      '• Codex showed:',
      '  Waiting for startup  · esc cancel',
      '',
      '› Ask Codex to do anything',
      '',
    ].join('\n');

    // Act / Assert
    should(paneShowsStartupWait(capture('startup-queued-slash').visible)).be.true();
    should(paneShowsStartupWait(quoted)).be.false();
    should(promptIsReady(quoted, 3, 2)).be.true();
  });
});

describe('claude development-channels warning (2.1.353 draws the hint in lowercase)', () => {
  const screen = (): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/startup-dialogs/claude-2.1.353-dev-channels.txt'), 'utf8');

  it('should be recognised and answered with option 1, exactly as the 2.1.317 text is (measured on a real 2.1.353 pane)', () => {
    // Act
    const actual = [startupDialogAction(screen()), devChannelsAction(screen())];

    // Assert
    should(actual).deepEqual([
      { kind: 'dev-channels', keys: ['Enter'] },
      { kind: 'dev-channels', keys: ['Enter'] },
    ]);
  });
});

describe('claude development-channels warning (2.1.317)', () => {
  const screen = (): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/startup-dialogs/claude-2.1.317-dev-channels.txt'), 'utf8');

  it('should be recognised and answered with option 1 (Enter on the highlighted row), never Exit', () => {
    // Act
    const actual = [startupDialogAction(screen()), devChannelsAction(screen())];

    // Assert
    should(actual).deepEqual([
      { kind: 'dev-channels', keys: ['Enter'] },
      { kind: 'dev-channels', keys: ['Enter'] },
    ]);
  });

  it('should answer nothing when the cursor sits on Exit: the dialog is not in its measured state, so no key is pressed', () => {
    // Arrange
    const onExit = screen().replace('❯ 1. I am using', '  1. I am using').replace('  2. Exit', '❯ 2. Exit');

    // Act
    const actual = [startupDialogAction(onExit), devChannelsAction(onExit)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('should answer nothing for a quoted copy of the warning above an unrelated live consent dialog', () => {
    // Arrange
    const live = [
      ' Do you want to proceed with this unrelated action?',
      ' ❯ 1. Yes',
      '   2. No, and tell Claude what to do differently',
      '',
      ' Esc to cancel',
    ].join('\n');
    const pane = `${screen()}\n${live}`;

    // Act
    const actual = [startupDialogAction(pane), devChannelsAction(pane)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('should answer nothing for a quoted warning with its two numbered options above an active UNNUMBERED consent menu', () => {
    // Arrange: the reviewer's case. Everything numbered below the title is the quoted dialog; the live menu has no numbers.
    // Two live rows right under the quoted dialog: the quoted title is still within the last 16 lines, as on screen.
    const pane = `${screen().trimEnd()}\n ❯ Yes\n   No`;

    // Act
    const actual = [startupDialogAction(pane), devChannelsAction(pane)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('should answer nothing when the cursor marker is on BOTH rows, or on neither', () => {
    const both = screen().replace('  2. Exit', '❯ 2. Exit');
    const neither = screen().replace('❯ 1. I am using', '  1. I am using');

    should([devChannelsAction(both), devChannelsAction(neither)]).deepEqual([undefined, undefined]);
  });

  it('should answer nothing for the title alone in scrollback above a normal composer', () => {
    // Arrange: the warning was quoted in an earlier answer; the live screen is the ordinary prompt.
    const pane = [
      ' WARNING: Loading development channels',
      '',
      ' ● That is the warning Claude printed on launch.',
      '',
      '╭──────────────────────────────────────────────╮',
      '│ >                                            │',
      '╰──────────────────────────────────────────────╯',
      '  ? for shortcuts',
    ].join('\n');

    // Act / Assert
    should([startupDialogAction(pane), devChannelsAction(pane)]).deepEqual([undefined, undefined]);
  });

  it('should answer nothing when any other line follows the dialog (a prompt, a second dialog, a stray line)', () => {
    const prompt = `${screen()}\n ❯ `;
    const stray = `${screen()}\n some other output`;

    should([devChannelsAction(prompt), devChannelsAction(stray)]).deepEqual([undefined, undefined]);
  });

  it('should answer nothing when the second numbered row is missing (the hint line stands where Exit should be)', () => {
    const oneRow = screen().replace('  2. Exit\n', '');

    should([startupDialogAction(oneRow), devChannelsAction(oneRow)]).deepEqual([undefined, undefined]);
  });

  it('should answer nothing when the body is not the measured one (edited text, a missing paragraph)', () => {
    const edited = screen().replace('only. Do not use', 'only. Please do use');
    const missing = screen().replace(' Channels: server:ferretry\n', '');

    should([devChannelsAction(edited), devChannelsAction(missing)]).deepEqual([undefined, undefined]);
  });

  it('should answer a dialog the pane wrapped to another width, and one drawn inside a box', () => {
    // Arrange
    const narrow = screen().replace(
      ' --dangerously-load-development-channels is for local channel development only. Do not use this option to run\n channels you',
      ' --dangerously-load-development-channels is for local channel\n development only. Do not use this option to run channels\n you',
    );
    const boxed = [
      '╭──────────────────────────────────────────────────╮',
      ...screen()
        .trimEnd()
        .split('\n')
        .map(line => `│${line.padEnd(50)}│`),
      '╰──────────────────────────────────────────────────╯',
    ].join('\n');

    // Act / Assert
    should([devChannelsAction(narrow), devChannelsAction(boxed)]).deepEqual([
      { kind: 'dev-channels', keys: ['Enter'] },
      { kind: 'dev-channels', keys: ['Enter'] },
    ]);
  });

  it('should answer the LAST copy of the dialog when an identical one was quoted above it, and a dialog drawn without its hint line', () => {
    const doubled = `${screen()}\n${screen()}`;
    const hintless = screen().replace(' Enter to confirm · Esc to cancel\n', '');

    should([devChannelsAction(doubled), devChannelsAction(hintless)]).deepEqual([
      { kind: 'dev-channels', keys: ['Enter'] },
      { kind: 'dev-channels', keys: ['Enter'] },
    ]);
  });

  it('should answer nothing when the warning has scrolled out of the bottom window', () => {
    // Arrange
    const pane = `${screen()}\n${Array.from({ length: 20 }, (_, i) => `output line ${String(i)}`).join('\n')}`;

    // Act
    const actual = devChannelsAction(pane);

    // Assert
    should(actual).be.undefined();
  });

  it('should answer nothing when the option set is not exactly the two measured rows', () => {
    // Arrange
    const extra = screen().replace('  2. Exit', '  2. Exit\n  3. Something else');
    const renamed = screen().replace('I am using this for local development', 'I am using this for production');

    // Act
    const actual = [devChannelsAction(extra), devChannelsAction(renamed)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('should answer nothing when the warning is shown without the development row, or is only talked about', () => {
    should(devChannelsAction('WARNING: Loading development channels\n❯ 1. Exit')).be.undefined();
    should(devChannelsAction('the user asked about the dev flag')).be.undefined();
    should(startupDialogAction('I read: loading development channels is only for development')).be.undefined();
  });
});

describe('startup dialogs keyed on the REGISTERED harness (a screen never picks the family)', () => {
  const frame = (name: string): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/harness-dialogs', `${name}.txt`), 'utf8');
  const claudeTrust =
    'Quick safety check: is this a project you created or one you trust?\n  1. Yes, I trust this folder\n❯ 2. No';
  const codexUpdate = frame('codex-0.156.1-update');

  it('should answer nothing for a key the family table has no row for, whatever the screen shows', () => {
    for (const harness of ['fake-third', 'claude', '']) {
      should(startupDialogAction(codexUpdate, { harness })).be.undefined();
      should(startupDialogAction(claudeTrust, { harness })).be.undefined();
    }
  });

  it('should give the harnesses the table names exactly the answers they had without an identity', () => {
    for (const harness of ['claude-code', 'codex']) {
      should(startupDialogAction(codexUpdate, { harness })).deepEqual(startupDialogAction(codexUpdate));
      should(startupDialogAction(claudeTrust, { harness })).deepEqual(startupDialogAction(claudeTrust));
    }
    should(startupDialogAction(claudeTrust, { harness: 'claude-code' })).not.be.undefined();
  });

  it('should hand a third harness’s pane to the wait, not to a keypress', () => {
    const step = nextReadinessStep(modal(...codexUpdate.split('\n')), noAttempts, { harness: 'fake-third' });

    should(step.kind).equal('wait');
  });
});

describe('claude "Switch model?" screen, answered only for the model Ferretry asked for', () => {
  const screen = (): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/startup-dialogs/claude-2.1.353-model-switch.txt'), 'utf8');

  it('should answer Yes (Enter on the highlighted row) when the model on screen is the one requested, by id or by name', () => {
    for (const requested of ['claude-sonnet-5-5', 'sonnet-5-5', 'Sonnet 5.5', 'claude-sonnet-5-5[1m]'])
      should(modelSwitchAction(screen(), requested)).deepEqual({
        kind: 'model-switch',
        keys: ['Enter'],
        // The EXACT row the answer was read from: the write itself must find this whole line on screen (finding 2).
        rows: ['❯ 1. Yes, switch to Sonnet 5.5'],
      });
  });

  it('should answer nothing when the model on screen is NOT the one requested', () => {
    for (const requested of ['claude-opus-5-5', 'sonnet', 'claude-sonnet-5-4', ''])
      should(modelSwitchAction(screen(), requested)).equal(undefined);
  });

  it('should answer nothing when the cursor is on No, the rows differ, or anything else follows the screen', () => {
    const moved = screen().replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No');
    const other = screen().replace('2. No, go back', '2. Never ask again');
    const trailing = screen() + '\n  ❯ run rm -rf\n';
    should([
      modelSwitchAction(moved, 'sonnet-5-5'),
      modelSwitchAction(other, 'sonnet-5-5'),
      modelSwitchAction(trailing, 'sonnet-5-5'),
      modelSwitchAction('no screen at all', 'sonnet-5-5'),
    ]).deepEqual([undefined, undefined, undefined, undefined]);
  });

  it('should say the screen is up for ANY model, and not for other text', () => {
    should([
      switchConfirmShown(screen()),
      switchConfirmShown('Switch model? is quoted in prose'),
      switchConfirmShown(''),
    ]).deepEqual(['model', undefined, undefined]);
  });

  it('should NOT say the screen is up for a title quoted above a ready composer, or a confirm with anything drawn after it', () => {
    const quoted = `${screen().split('\n')[0]}\nSwitch model?\nan earlier reply\n\n> `;
    const withComposer = `${screen().trimEnd()}\n> `;
    should([
      switchConfirmShown(quoted),
      switchConfirmShown(withComposer),
      switchConfirmShown('Switch model?\n> '),
    ]).deepEqual([undefined, undefined, undefined]);
  });

  // What the TUI draws in a narrower pane: every line word-wrapped at `width`, a continuation keeping its line's indent.
  const wrappedAt = (width: number): string =>
    screen()
      .split('\n')
      .flatMap(line => {
        const indent = /^\s*/u.exec(line)?.[0] ?? '';
        const out: string[] = [];
        let row = '';
        for (const word of line.trim().split(/\s+/u)) {
          const joined = row === '' ? indent + word : `${row} ${word}`;
          if (row !== '' && joined.length > width) {
            out.push(row);
            row = `${indent}${word}`;
          } else row = joined;
        }
        out.push(row);
        return out;
      })
      .join('\n');

  it('should say the confirm is up when its lead and rows wrap in a 24-, 48-, 80- or 120-column pane', () => {
    for (const width of [24, 48, 80, 120]) {
      const pane = wrappedAt(width);
      should([width, pane.split('\n').every(line => line.length <= width), switchConfirmShown(pane)]).deepEqual([
        width,
        true,
        'model',
      ]);
    }
    // The confirm reads as a wrapped lead at 48 columns: more than one row before the first numbered row.
    should(wrappedAt(48).split('\n').indexOf('  Switch model?')).greaterThan(-1);
    should(wrappedAt(48).split('\n').length).greaterThan(screen().split('\n').length);
  });

  it('should NOT say a wrapped confirm is up when the quoted title sits above a ready composer or anything is drawn after it', () => {
    for (const width of [24, 48, 80, 120]) {
      const pane = wrappedAt(width);
      should([
        width,
        switchConfirmShown(`${pane}\n\n> `),
        switchConfirmShown(`${pane.trimEnd()}\n> `),
        switchConfirmShown(`${pane.split('\n').slice(0, -2).join('\n')}\n> `),
        switchConfirmShown(`${pane}\n  ❯ run rm -rf`),
      ]).deepEqual([width, undefined, undefined, undefined, undefined]);
    }
  });

  it('should never be answered by the generic startup answer: only a Ferretry-sent switch names the model', () => {
    should(startupDialogAction(screen())).equal(undefined);
  });

  it('should read the confirm a typed /model raised as a command the TUI consumed, not as a started turn (finding 3)', () => {
    const frame: DeliveryFrame = { alive: true, dead: false, promptReady: false, visible: `> /model\n${screen()}` };
    should(classifySubmit(frame, '/model claude-sonnet-5-5', 'chars')).deepEqual({
      kind: 'delivered',
      outcome: 'handled-local',
    });
    // Only a /model can have raised it: any other text with that screen up is whatever it was before.
    should(classifySubmit(frame, 'say hello', 'chars')).deepEqual({ kind: 'delivered', outcome: 'turn-started' });
    // And a /model that was merely QUOTED in a sentence is not a command.
    should(classifySubmit(frame, 'please run /model later', 'chars')).deepEqual({
      kind: 'delivered',
      outcome: 'turn-started',
    });
  });
});

describe('claude "Change effort level?" screen, answered only for the level Ferretry asked for', () => {
  const read = (name: string): string =>
    readFileSync(join(import.meta.dir, '../../../fixtures/startup-dialogs', name), 'utf8');
  const screen = (): string => read('claude-2.1.353-effort-switch.txt');
  const frameOf = (visible: string): DeliveryFrame => ({ alive: true, dead: false, promptReady: false, visible });

  it('should answer Yes (Enter on the highlighted row) for the level on screen, with the exact row it was read from', () => {
    should(modelSwitchAction(screen(), 'low')).deepEqual({
      kind: 'effort-switch',
      keys: ['Enter'],
      rows: ['❯ 1. Yes, switch to low'],
    });
  });

  it('should answer it in a pane so narrow that the lead wraps', () => {
    const narrow = screen().replace('slower and use more', 'slower and\n  use more');
    should(modelSwitchAction(narrow, 'low')?.keys).deepEqual(['Enter']);
  });

  it('should answer nothing for another level, for a model, or for a level at the model’s own confirm', () => {
    for (const requested of ['medium', 'high', 'xhigh', 'max', 'auto', 'Low', '', 'claude-opus-5-6'])
      should(modelSwitchAction(screen(), requested)).equal(undefined);
    const model = read('claude-2.1.353-model-switch.txt').replace('Sonnet 5.5', 'low');
    should(modelSwitchAction(model, 'low')).equal(undefined);
  });

  it('should answer nothing when the cursor is on No, a row differs, or anything else follows the screen', () => {
    const moved = screen().replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No');
    const other = screen().replace('2. No, go back', '2. Never ask again');
    should([moved, other, `${screen()}\n> `].map(pane => modelSwitchAction(pane, 'low'))).deepEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('should say which confirm is up, and nothing for its title quoted above a composer', () => {
    should(switchConfirmShown(screen())).equal('effort');
    should(switchConfirmShown('  Change effort level?\n> ')).equal(undefined);
  });

  it('should have tmux look for this confirm’s own title in the write, and for the model’s after a model', () => {
    should(switchOnScreen('low')).deepEqual(['Change effort level', '❯ 1. Yes']);
    should(switchOnScreen('claude-opus-5-6')).deepEqual(['Switch model', '❯ 1. Yes']);
  });

  it('should read it as a command the TUI consumed only after an /effort, never after a /model or a message', () => {
    const frame = frameOf(`❯ /effort low\n${screen()}`);
    const outcomeOf = (text: string): string => {
      const read = classifySubmit(frame, text, 'chars');
      return read.kind === 'delivered' ? read.outcome : read.kind;
    };
    should(outcomeOf('/effort low')).equal('handled-local');
    should(outcomeOf('/model claude-opus-5-6')).not.equal('handled-local');
    should(outcomeOf('say hello')).not.equal('handled-local');
  });
});

/**
 * The sender must NEVER hear "delivered" for a text that still stands in the box. After Enter, a message with a `|` at
 * the wrap that a swallowed Enter left typed was read back without its `|`, so it no longer matched the payload and
 * `classifySubmit` answered `turn-started` for a text still in the composer.
 */
describe('a pipe at the wrap: Enter swallowed, the text still stands in the box', () => {
  const RULE = '─'.repeat(40);
  const PAYLOAD = 'aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn ooo | grep -n own-kill';
  const WRAPPED = ['aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn ooo |', 'grep -n own-kill'];
  const claudeBox = (...rows: readonly string[]): string =>
    [RULE, ...rows, RULE, '  ⏵⏵ bypass permissions on'].join('\n');
  const frameOf = (visible: string, over: Partial<DeliveryFrame> = {}): DeliveryFrame => ({
    alive: true,
    dead: false,
    promptReady: false,
    cursorX: 18,
    cursorY: 2,
    visible,
    ...over,
  });

  it('should say holding, not delivered, for a wrapped message whose row ends in a pipe', () => {
    const frame = frameOf(claudeBox(`❯ ${WRAPPED[0]}`, `  ${WRAPPED[1]}`));
    should(classifySubmit(frame, PAYLOAD, 'chars')).deepEqual({ kind: 'holding' });
  });

  it('should say holding for a message whose wrapped row BEGINS with a pipe', () => {
    const text = 'first part of a long row | second part';
    const frame = frameOf(claudeBox('❯ first part of a long row', '  | second part'), { cursorX: 16, cursorY: 2 });
    should(classifySubmit(frame, text, 'chars')).deepEqual({ kind: 'holding' });
  });

  it('should say holding for a message that simply ends with a pipe', () => {
    const frame = frameOf(claudeBox('❯ run a | b |'), { cursorX: 15, cursorY: 1 });
    should(classifySubmit(frame, 'run a | b |', 'chars')).deepEqual({ kind: 'holding' });
  });

  it('should still say delivered once the text has left the box', () => {
    const frame = frameOf(claudeBox('❯ ', ''), { cursorX: 2, cursorY: 1 });
    should(classifySubmit(frame, PAYLOAD, 'chars')).deepEqual({ kind: 'delivered', outcome: 'turn-started' });
  });

  it("should count a person's own unsent text that ends in a pipe as an occupied composer", () => {
    const frame = frameOf(claudeBox('❯ grep foo |'), { cursorX: 14, cursorY: 1 });
    should(occupiedComposer(frame)).equal('grep foo |');
    should(composerState(frame)).deepEqual({ kind: 'input', text: 'grep foo |' });
  });

  it("should keep a person's wrapped table in the box as it is typed", () => {
    const frame = frameOf(claudeBox('❯ | a | b |', '  |---|---|', '  | 1 | 2 |'), { cursorX: 11, cursorY: 3 });
    should(occupiedComposer(frame)).equal('| a | b |\n|---|---|\n| 1 | 2 |');
  });
});

/** The landing proof BEFORE Enter, for both harnesses: a message with a pipe at the wrap must read as landed. */
describe('a pipe at the wrap: the landing proof before Enter', () => {
  const RULE = '─'.repeat(40);
  const PAYLOAD = 'aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn ooo | grep -n own-kill';
  const ROWS = ['aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj kkkk llll mmmm nnnn ooo |', 'grep -n own-kill'];
  const landed = (visible: string, x: number, y: number) =>
    composerLanding({ alive: true, dead: false, promptReady: false, cursorX: x, cursorY: y, visible }, PAYLOAD, false);

  it("should prove the wrapped message landed in Claude's box (two rules, no side frame)", () => {
    const frame = [RULE, `❯ ${ROWS[0]}`, `  ${ROWS[1]}`, RULE, '  ⏵⏵ bypass permissions on'].join('\n');
    should(landed(frame, 18, 2)).equal('chars');
  });

  it('should prove it for Codex (`›`, indented continuation rows, no rule under the box)', () => {
    const frame = [`› ${ROWS[0]}`, `  ${ROWS[1]}`, '', '  gpt-5 default · ~/work'].join('\n');
    should(landed(frame, 18, 1)).equal('chars');
  });
});

describe('pasted text with a pipe in it', () => {
  it('should not read a pipe at all: the box draws the collapsed paste as a chip, so a swallowed Enter is still holding', () => {
    const text = 'rows | of\na table |\n| end';
    const chip = '[Pasted text #1 +2 lines]';
    const frame: DeliveryFrame = {
      alive: true,
      dead: false,
      promptReady: false,
      visible: ['─'.repeat(40), `❯ ${chip}`, '─'.repeat(40), '  ⏵⏵ bypass permissions on'].join('\n'),
      cursorX: 27,
      cursorY: 1,
    };

    should(classifySubmit(frame, text, 'placeholder')).deepEqual({ kind: 'holding' });
    should(classifySubmit({ ...frame, visible: frame.visible.replace(chip, '') }, text, 'placeholder')).deepEqual({
      kind: 'delivered',
      outcome: 'turn-started',
    });
  });
});
