import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import {
  idlePromptShown,
  paneActiveWork,
  paneBlockingPrompt,
  paneShowsActiveWork,
  paneShowsCompacting,
  paneShowsPermissionPrompt,
  paneShowsQuestionForm,
  promptIsReady,
  QUESTION_FORM_SAYS,
} from '../../../../daemon/lib/tmux/pane.ts';

/** Claude 2.1.281's one-shot auto-mode dialog, as a bypass agent showed it: rows with no numbers. */
const AUTO_NUDGE = [
  ' Make auto mode your default permission mode?',
  '',
  '   Auto mode lets Claude handle permission prompts automatically.',
  '',
  '   ❯ Yes, set auto mode as my default permission mode',
  '     No, keep bypass permissions',
].join('\n');

/**
 * Frames taken from the two harnesses this daemon launches. The point of every case here is that a
 * WRONG answer sends keystrokes into a live turn or a modal, so each one names the screen it is.
 */
describe('pane active-work evidence', () => {
  it('should read every shape of active turn both harnesses render', () => {
    // Arrange
    const busy = {
      codexInterruptHint: 'Working (6m52s • Esc to interrupt)',
      claudeInterruptHint: '  ⏵⏵ accept edits on (shift+tab)   ctrl+c to interrupt',
      codexElapsedClipped: '• Working (12s',
      claudeElapsedWithTokens: '✻ Lollygagging… (34s · ⚒ 2.1k tokens)',
      claudeElapsedSpaced: '(5m 45s · ↓ 17.2k tokens)',
      tokenCounterAlone: '17.2k tokens · esc',
      spinnerPhrase: '✢ Fixing the stall detector so it stops lying…',
      spinnerMark: '⏺ Searching…',
    };

    // Act
    const actual = Object.fromEntries(Object.entries(busy).map(([name, frame]) => [name, paneShowsActiveWork(frame)]));

    // Assert
    should(actual).deepEqual(
      Object.fromEntries(Object.keys(busy).map(name => [name, true])),
      'every rendered active turn must read as busy',
    );
  });

  it('should refuse the idle frames that merely look like work', () => {
    // Arrange
    const idle = {
      // Codex prints this footer permanently WHILE IDLE whenever a background terminal exists.
      backgroundTerminalFooter: '1 background terminal running\n> ',
      // A tool RESULT truncation ellipsis, not a spinner.
      truncatedToolResult: '⏺ Read 400 lines from a very long file and then some more text…',
      // A parenthesised duration with no counter separator is prose, not a status line.
      proseDuration: 'the deploy took (45s) end to end',
      emptyPrompt: '> ',
    };

    // Act
    const actual = Object.fromEntries(Object.entries(idle).map(([name, frame]) => [name, paneShowsActiveWork(frame)]));

    // Assert
    should(actual).deepEqual(
      Object.fromEntries(Object.keys(idle).map(name => [name, false])),
      'an idle frame must never read as busy',
    );
  });
});

describe('pane readiness', () => {
  it('should refuse every startup modal a harness parks on, even when it renders a prompt line', () => {
    // Arrange — each modal, with a prompt-shaped line under it exactly as the TUI draws it.
    const modals = [
      'Do you trust the contents of this directory?\n❯ 1. Yes, proceed\n  2. No, exit\n> ',
      'Trust this folder? Codex can read, edit, and run files here\n> ',
      'Skills still load. Opening will not change saved trust.\n> ',
      'Do you trust the files in this folder?\n> ',
      'Quick safety check: is this a project you created or one you trust?\n> ',
      'Yes, I trust this folder\n> ',
      'Press enter to continue\n> ',
      'Choose the text style that looks best\n> ',
      'Select theme\n> ',
      'Yes, I accept the risk\nNo, exit\n> ',
      'Invalid API key · Please run /login\n> ',
      'Detected a custom API key in your environment\n> ',
      'Do you want to use this API key?\n> ',
      'Sign in to continue\n> ',
      'Log in with your account\n> ',
    ];

    // Act
    const ready = modals.filter(frame => promptIsReady(frame));

    // Assert
    should(ready).deepEqual([], 'no startup modal may be reported as ready to accept a turn');
  });

  it('should treat the post-interrupt banner as ready and a live turn as not', () => {
    // Act
    const actual = {
      interrupted: promptIsReady('Tell the model what to do differently'),
      working: promptIsReady('✻ Lollygagging… (34s · ⚒ 2.1k tokens)\n> '),
    };

    // Assert
    should(actual).deepEqual(
      { interrupted: true, working: false },
      'a stopped turn is editable; a running one must never be typed into',
    );
  });

  it('should trust the cursor line when tmux reports one and fall back to the tail otherwise', () => {
    // Arrange
    const frame = ['scrollback line', '│ > ', '  2. an option'].join('\n');

    // Act
    const actual = {
      atPrompt: promptIsReady(frame, 1, 2),
      cursorPastComposer: promptIsReady(frame, 1, 9),
      cursorOnNumberedRow: promptIsReady(frame, 2, 0),
      cursorOutOfRange: promptIsReady(frame, 99, 0),
      noCursor: promptIsReady(frame),
      noPromptAnywhere: promptIsReady('just some output\nand more of it'),
    };

    // Assert
    should(actual).deepEqual(
      {
        atPrompt: true,
        cursorPastComposer: false,
        cursorOnNumberedRow: false,
        cursorOutOfRange: true,
        noCursor: true,
        noPromptAnywhere: false,
      },
      'readiness follows the cursor when tmux reports one, and the last 30 lines when it does not',
    );
  });
});

describe('paneShowsPermissionPrompt', () => {
  it("should recognise Claude's and Codex's permission prompts", () => {
    const claude = [
      '⏺ Bash(rm -rf build)',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for rm commands',
      '   3. No, and tell Claude what to do differently (esc)',
    ].join('\n');
    const codex = [
      'Would you like to run the following command?',
      '  $ git push',
      '› 1. Yes, proceed',
      '  2. No, and tell Codex what to do differently',
    ].join('\r\n');
    should(paneShowsPermissionPrompt(claude)).be.true();
    should(paneShowsPermissionPrompt(codex)).be.true();
  });

  it('should not read prose, a lone choice, or a list without a question as a prompt', () => {
    should(paneShowsPermissionPrompt('Do you want to know more? I can explain.')).be.false();
    should(paneShowsPermissionPrompt('Do you want to proceed?\n❯ 1. Yes')).be.false();
    should(paneShowsPermissionPrompt('Steps:\n1. build\n2. test\n3. ship')).be.false();
  });

  it('should ignore a prompt that has scrolled out of the bottom of the frame', () => {
    const old = 'Do you want to proceed?\n❯ 1. Yes\n  2. No';
    should(paneShowsPermissionPrompt([old, ...Array.from({ length: 30 }, () => 'output')].join('\n'))).be.false();
  });
});

describe('paneShowsPermissionPrompt on a tall pane', () => {
  it('should find a prompt drawn near the top of a pane padded with blank rows', () => {
    const frame = `Do you want to proceed?\n❯ 1. Yes\n  2. No${'\n'.repeat(40)}`;
    should(paneShowsPermissionPrompt(frame)).be.true();
  });
});

describe('paneBlockingPrompt', () => {
  it('should name the auto-mode dialog a bypass agent was parked on', () => {
    should(paneBlockingPrompt(AUTO_NUDGE)).equal('Make auto mode your default permission mode?');
  });

  it('should name each harness dialog in the words a person is shown for it', () => {
    // Act
    const actual = [
      'Switch your default effort to medium?\n❯ Yes, use medium effort by default',
      'Try the new fullscreen renderer?\n  Yes, try it   Not now',
      'Quick safety check: is this a project you created or one you trust?\n❯ 1. Yes, I trust this folder',
      'Do you trust the contents of this directory?\n› 1. Yes, continue',
      'Trust this folder? Codex can read, edit, and run files here\n› 1. Trust and continue',
      'Opening will not change saved trust.\n› 1. Open restricted',
      'Choose the text style that looks best with your terminal\n\n ❯ 1. Dark mode ✔\n   2. Light mode',
      'Detected a custom API key\nDo you want to use this API key?',
      '❯ 1. Resume from summary (recommended)\n  2. Resume full session as-is',
    ].map(paneBlockingPrompt);

    // Assert
    should(actual).deepEqual([
      'Switch your default effort level?',
      'Try the new fullscreen renderer?',
      'Do you trust this folder?',
      'Do you trust this folder?',
      'Do you trust this folder?',
      'Open this untrusted folder restricted?',
      'Choose a text style (first-run setup)',
      'Use the custom API key it detected?',
      'Resume from a summary, or the full session?',
    ]);
  });

  it('3449 r2: should name the theme picker by its structure, never its heading quoted above an idle composer', () => {
    const rule = '─'.repeat(40);
    const quoted = [
      '  Choose the text style that looks best with your terminal',
      '',
      '❯ 1. pick dark mode for me',
      '',
      rule,
      '❯ ',
      rule,
      '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
    ].join('\n');
    const picker = [
      " Let's get started.",
      '',
      ' Choose the text style that looks best with your terminal',
      ' To change this later, run /theme',
      '',
      ' ❯ 1. Dark mode ✔',
      '   2. Light mode',
    ].join('\n');

    should(paneBlockingPrompt(quoted)).be.undefined();
    should(paneBlockingPrompt('Choose the text style that looks best')).be.undefined();
    should(paneBlockingPrompt(picker)).equal('Choose a text style (first-run setup)');
  });

  it('should name nothing for an idle prompt, a working turn or a permission prompt', () => {
    should(paneBlockingPrompt('  ? for shortcuts\n│ > ')).be.undefined();
    should(paneBlockingPrompt('✽ Pontificating… (3s · esc to interrupt)')).be.undefined();
    should(paneBlockingPrompt('Do you want to proceed?\n❯ 1. Yes\n  2. No')).be.undefined();
  });

  it('should ignore a dialog that has scrolled out of the bottom of the frame', () => {
    should(paneBlockingPrompt([AUTO_NUDGE, ...Array.from({ length: 30 }, () => 'output')].join('\n'))).be.undefined();
  });

  it('should never read the auto-mode dialog as a ready prompt, though its cursor row looks like one', () => {
    // The `❯ Yes, set auto mode…` row matches the prompt shape, and the daemon used to type into it.
    should(promptIsReady(AUTO_NUDGE)).be.false();
    should(promptIsReady(AUTO_NUDGE, 4, 3)).be.false();
  });
});

describe('pane readiness under a permission prompt', () => {
  const FIXTURES = join(import.meta.dir, '../../../fixtures/permission-prompts');

  it('should never call a pane ready while it shows a permission prompt, wherever tmux puts the cursor', () => {
    for (const name of readdirSync(FIXTURES)) {
      const frame = readFileSync(join(FIXTURES, name), 'utf8');
      const rows = frame.split('\n').length;
      should([promptIsReady(frame), promptIsReady(frame, rows - 1, 0), promptIsReady(frame, 0, 0)]).deepEqual(
        [false, false, false],
        name,
      );
    }
  });

  it('should still call a pane ready when a numbered question in the agent’s own words sits above its composer', () => {
    // The agent asked in prose and is idle: this is the person's turn, not a permission prompt.
    const frame = '● Would you like to proceed?\n  1. Ship it\n  2. Hold off\n\n────────\n❯ \n────────';
    should(promptIsReady(frame, 5, 2)).be.true();
  });
});

describe('pane readiness under a harness dialog', () => {
  const FIXTURES = join(import.meta.dir, '../../../fixtures/harness-dialogs');

  it('should never call a pane ready while it shows a harness dialog, wherever tmux puts the cursor', () => {
    // Arrange — Codex’s `› 1. Review hooks` row is shaped like a composer line.
    for (const name of readdirSync(FIXTURES)) {
      const frame = readFileSync(join(FIXTURES, name), 'utf8');
      const rows = frame.split('\n').length;

      // Act
      const actual = [promptIsReady(frame), promptIsReady(frame, rows - 1, 0), promptIsReady(frame, 0, 0)];

      // Assert
      should(actual).deepEqual([false, false, false], name);
    }
  });

  it('should name the hooks review as not ready, with the cursor on the first row and on another', () => {
    // Act
    const actual = ['codex-0.156.1-hooks-review', 'codex-0.156.1-hooks-review-moved', 'codex-0.145.0-hooks-review'].map(
      name => promptIsReady(readFileSync(join(FIXTURES, `${name}.txt`), 'utf8')),
    );

    // Assert
    should(actual).deepEqual([false, false, false]);
  });

  it('should still call an idle Codex composer ready', () => {
    // Arrange
    const frame = ['• Done.', '', '› Ask Codex to do anything', '', '  gpt-5.1-codex · 98% context left'].join('\n');

    // Act
    const actual = promptIsReady(frame, 2, 2);

    // Assert
    should(actual).be.true();
  });
});

describe('pane readiness under the feedback-draft panel', () => {
  // A REAL Claude Code 2.1.281 frame (80 columns), captured from a session the daemon held at "working"
  // for three hours: the turn is done (`done 12:09 AM · 5 shells still running`), the panel above the
  // composer truncates its title with `…`, and the composer holds a dim ghost suggestion.
  const FIXTURES = join(import.meta.dir, '../../../fixtures/composer');
  const NAME = 'claude-2.1.281-feedback-draft-idle';
  const frame = readFileSync(join(FIXTURES, `${NAME}.txt`), 'utf8');
  const [cursorX, cursorY] = readFileSync(join(FIXTURES, `${NAME}.cursor`), 'utf8')
    .trim()
    .split('|')
    .map(Number);

  it('should read the finished turn as idle and ready, not as a spinner', () => {
    // Act
    const actual = {
      working: paneShowsActiveWork(frame),
      work: paneActiveWork(frame),
      ready: promptIsReady(frame, cursorY, cursorX),
    };

    // Assert
    should(actual).deepEqual({ working: false, work: undefined, ready: true });
  });

  it('should still read a running turn drawn over the same panel as busy', () => {
    // Arrange — the same frame mid-turn: the done line is the live spinner and the footer the interrupt hint.
    const busy = frame
      .replace(/^✻ Crunched for .*$/mu, '✻ Crunching… (12s · ↓ 1.4k tokens)')
      .replace('bypass permissions on ·', 'bypass permissions on · esc to interrupt ·');
    const bare = frame.replace(/^✻ Crunched for .*$/mu, '✽ Tomfoolering…');

    // Act
    const actual = { status: paneActiveWork(busy), spinner: paneActiveWork(bare) };

    // Assert
    should(actual).deepEqual({ status: 'status', spinner: 'spinner' });
  });

  it('should read a spinner only at the left edge, never inside a box', () => {
    // Act
    const actual = {
      boxedPhrase: paneShowsActiveWork('│ ✻ Bug report drafted: a title long enough to clip… │'),
      boxedMark: paneShowsActiveWork('│ ⏺ Searching… │'),
      indentedPhrase: paneShowsActiveWork('  ✶ Vibing…'),
      laterLinePhrase: paneShowsActiveWork('some output\n✢ Effecting…'),
    };

    // Assert
    should(actual).deepEqual({ boxedPhrase: false, boxedMark: false, indentedPhrase: true, laterLinePhrase: true });
  });
});

describe('B188 a compaction is work, whatever the tick glyph', () => {
  const FIXTURES = join(import.meta.dir, '../../../fixtures/composer');
  const START = readFileSync(join(FIXTURES, 'claude-2.1.30x-compacting-start-middot.txt'), 'utf8');
  const [cursorX, cursorY] = readFileSync(join(FIXTURES, 'claude-2.1.30x-compacting-start-middot.cursor'), 'utf8')
    .trim()
    .split('|')
    .map(Number);
  /** The same frame with its compaction line replaced. */
  const withLine = (line: string): string => START.replace('· Compacting conversation…', line);

  it('B188 a Compacting line on a · tick reads as status, and the empty composer is not ready', () => {
    // Act
    const actual = {
      work: paneActiveWork(START),
      ready: promptIsReady(START, cursorY, cursorX),
      idle: idlePromptShown(START),
    };

    // Assert
    should(actual).deepEqual({ work: 'status', ready: false, idle: false });
  });

  it('B188 a Compacting line on an ASCII * tick reads as status', () => {
    // Act
    const actual = paneActiveWork(withLine('* Compacting conversation…'));

    // Assert
    should(actual).equal('status');
  });

  it('B188 a Compacting line with (3s) and no counter reads as status', () => {
    // Act
    const actual = {
      middot: paneActiveWork(withLine('· Compacting conversation… (3s)')),
      star: paneActiveWork(withLine('✶ Compacting conversation… (3s)')),
      ink: ['✻', '✳', '✶', '✽', '✢', '∗'].map(glyph => paneActiveWork(withLine(`${glyph} Compacting conversation…`))),
    };

    // Assert
    should(actual).deepEqual({
      middot: 'status',
      star: 'status',
      ink: ['status', 'status', 'status', 'status', 'status', 'status'],
    });
  });

  it('B188 a "· Compacting the notes…" bullet in prose far above the composer does not', () => {
    // Arrange — thirteen rows of conversation sit between the bullet and the bottom of the frame.
    const prose = ['· Compacting the notes…', ...Array.from({ length: 13 }, (_, row) => `  line ${row + 1}`)].join(
      '\n',
    );

    // Act
    const actual = {
      far: paneActiveWork(`${prose}\n❯ `),
      noEllipsis: paneActiveWork(withLine('· Compacting conversation')),
      boxed: paneActiveWork(withLine('│ · Compacting conversation… │')),
    };

    // Assert
    should(actual).deepEqual({ far: undefined, noEllipsis: undefined, boxed: undefined });
  });

  it('B188 a bullet prose line that is not a compaction still reads idle (the general spinner phrase is unchanged)', () => {
    // Act
    const actual = {
      middot: paneActiveWork('· Reading the notes… and more\n❯ '),
      star: paneActiveWork('* Reading the notes… and more\n❯ '),
      ready: promptIsReady('· Reading the notes…\n❯ ', 1, 2),
    };

    // Assert
    should(actual).deepEqual({ middot: undefined, star: undefined, ready: true });
  });

  it('B188 the status line counts only inside the 12 rows above the end of the frame', () => {
    // Arrange — the line sits at row N counted from the last row (row 1): 12 rows is the window.
    const rowsBelow = (below: number): string =>
      ['· Compacting conversation…', ...Array.from({ length: below - 1 }, (_, row) => `  detail row ${row + 1}`)].join(
        '\n',
      );

    // Act
    const actual = {
      twelfth: paneShowsCompacting(rowsBelow(12)),
      thirteenth: paneShowsCompacting(rowsBelow(13)),
      sixteenth: paneShowsCompacting(rowsBelow(16)),
      workAtTwelfth: paneActiveWork(rowsBelow(12)),
      workAtThirteenth: paneActiveWork(rowsBelow(13)),
    };

    // Assert
    should(actual).deepEqual({
      twelfth: true,
      thirteenth: false,
      sixteenth: false,
      workAtTwelfth: 'status',
      workAtThirteenth: undefined,
    });
  });

  it('B188 trailing blank rows do not push a live status line out of the window', () => {
    // Act
    const actual = paneShowsCompacting(`· Compacting conversation…\n${'\n'.repeat(30)}`);

    // Assert
    should(actual).be.true();
  });

  it('B188 ordinary prose that starts "Compacting" just above a quiet composer is not a compaction', () => {
    // Inside the window, right over the composer, but not Claude's status wording or its valid suffix.
    for (const line of [
      '  * Compacting the notes… is next',
      '· Compacting the notes…',
      '• Compacting conversation… (3s)',
      '* Compacting conversation… is what the log said',
      '· Compacting conversation… (see the notes)',
      '· Compacting conversation… and then more',
    ]) {
      should([line, paneActiveWork(withLine(line)), paneShowsCompacting(withLine(line))]).deepEqual([
        line,
        undefined,
        false,
      ]);
      should([line, idlePromptShown(withLine(line))]).deepEqual([line, true]);
    }
  });

  it('B188 the word Compacting without a glyph and an ellipsis is not work', () => {
    // Act
    const actual = [
      paneActiveWork(withLine('Compacting is what the harness calls it')),
      paneActiveWork(withLine('· Compacting')),
    ];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('B188 a Compacting line with the interrupt hint alone reads as status in both ellipses', () => {
    // Act
    const actual = {
      unicode: paneActiveWork(withLine('✢ Compacting conversation… (esc to interrupt)')),
      ascii: paneActiveWork(withLine('✢ Compacting conversation... (esc to interrupt)')),
      readyUnicode: promptIsReady(withLine('✢ Compacting conversation… (esc to interrupt)'), cursorY, cursorX),
      // The interrupt hint alone already reads as work; what the compaction flag needs is the status line itself.
      compactingUnicode: paneShowsCompacting(withLine('✢ Compacting conversation… (esc to interrupt)')),
      compactingAscii: paneShowsCompacting(withLine('✢ Compacting conversation... (esc to interrupt)')),
    };

    // Assert
    should(actual).deepEqual({
      unicode: 'status',
      ascii: 'status',
      readyUnicode: false,
      compactingUnicode: true,
      compactingAscii: true,
    });
  });

  it('B188 idlePromptShown is true for an idle composer holding a draft; promptIsReady stays false', () => {
    // Arrange
    const idle = '✻ Compacted while idle · done 10:56 AM\n\n────\n❯ a draft left in the box\n────\n';

    // Act
    const actual = { idle: idlePromptShown(idle), ready: promptIsReady(idle, 3, 12) };

    // Assert
    should(actual).deepEqual({ idle: true, ready: false });
  });
});

describe('the words of a busy or blocked screen, read only where the harness draws them', () => {
  // v4 held an idle lead "not prompt-ready" for six and a half hours, and every send to it waited: the startup
  // blockers ('sign in', 'log in', …) and the live-status readings ('esc to interrupt', `(12s ·`, `1.2k tokens ·`)
  // were matched over the WHOLE frame, so an agent's own prose above an idle composer read as a modal or a turn.
  const FIXTURES = join(import.meta.dir, '../../../fixtures/composer');
  const fixture = (name: string) => {
    const frame = readFileSync(join(FIXTURES, `${name}.txt`), 'utf8');
    const [x, y] = readFileSync(join(FIXTURES, `${name}.cursor`), 'utf8')
      .trim()
      .split('|')
      .map(Number);
    return { frame, x: x as number, y: y as number };
  };
  /** What an agent might write in its last message: every trap word, quoted, in prose. */
  const PROSE = [
    '  The plan: design in two phases, then sign in to the tracker and log in to CI.',
    '  If it hangs, press enter to continue or answer "no, exit"; the footer says',
    '  \'esc to interrupt\' while it runs, e.g. "(12s · ↓ 3.4k tokens · esc to interrupt)".',
    '  Codex prints "working (5m" for the same thing.',
  ];
  /** The frame with the prose put directly above the LAST row matching `before` (the composer, or the done line). */
  const withProse = (frame: string, before: RegExp) => {
    const lines = frame.split('\n');
    const at = lines.findLastIndex(line => before.test(line));
    if (at < 0) throw new Error(`the fixture has no ${String(before)} row`);
    // Replace as many rows as are inserted, so the cursor row the fixture recorded is still the composer's, and keep
    // the blank row both harnesses draw between their transcript and what sits on the composer.
    lines.splice(at - PROSE.length - 1, PROSE.length, ...PROSE);
    return lines.join('\n');
  };
  const read = (frame: string, x: number, y: number) => ({
    ready: promptIsReady(frame, y, x),
    idle: idlePromptShown(frame),
    work: paneActiveWork(frame) ?? 'none',
  });

  it('should read an idle Claude pane whose transcript quotes every trap word as ready', () => {
    // Arrange — the real idle 2.1.281 frame (feedback-draft panel and all), the prose above its done line.
    const { frame, x, y } = fixture('claude-2.1.281-feedback-draft-idle');
    const quoted = withProse(frame, /^✻ Crunched for /u);

    // Act / Assert — before the scoping, this read `{ ready: false, idle: false, work: 'status' }`.
    should(read(quoted, x, y)).deepEqual({ ready: true, idle: true, work: 'none' });
  });

  it('should read an idle Codex pane whose transcript quotes every trap word as ready', () => {
    // Arrange
    const { frame, x, y } = fixture('codex-0.156.1-idle-empty');
    const quoted = withProse(frame, /^› /u);

    // Act / Assert
    should(read(quoted, x, y)).deepEqual({ ready: true, idle: true, work: 'none' });
  });

  it('should still read the harness’s own status line above the composer as a turn, on both harnesses', () => {
    // Arrange — the status row a running turn draws above the composer: Claude's spinner, Codex's Working line.
    const claude = fixture('claude-2.1.281-feedback-draft-idle');
    const codex = fixture('codex-0.156.1-idle-empty');
    const claudeBusy = claude.frame.replace(/^✻ Crunched for .*$/mu, '✻ Crunching… (12s · ↓ 1.4k tokens)');
    const claudeClipped = claude.frame.replace(
      /^✻ Crunched for .*$/mu,
      '✻ Crunching… (esc to interrupt · ctrl+t to sh',
    );
    // Reduced motion (`prefersReducedMotion`): Claude 2.1.317 draws the spinner as a still `●`.
    const claudeStill = claude.frame.replace(/^✻ Crunched for .*$/mu, '● Crunching… (12s · ↓ 1.4k tokens)');
    const codexBusy = withProse(codex.frame, /^› /u).replace(
      /^ {2}Codex prints .*$/mu,
      '• Working (5s • esc to interrupt)',
    );

    // Act
    const actual = [claudeBusy, claudeClipped, claudeStill, codexBusy].map(frame => paneActiveWork(frame));

    // Assert
    should(actual).deepEqual(['status', 'status', 'status', 'status']);
    should(promptIsReady(claudeStill, claude.y, claude.x)).be.false();
  });

  it('should still read Codex’s status header drawn without its bullet (animations off) as a turn', () => {
    // Arrange — Codex 0.163 hides the glyph under `tui.animations = false`; the header still starts the row.
    const { frame, x, y } = fixture('codex-0.163.0-busy-empty');
    const bare = frame.replace(/^• Working \(/mu, 'Working (');

    // Act / Assert
    should(bare).not.equal(frame);
    should(read(bare, x, y)).deepEqual({ ready: false, idle: false, work: 'status' });
  });

  it('should not read a bullet of prose that mentions the interrupt hint as a turn', () => {
    // Arrange — Codex draws its own messages as `•` bullets too; only a status line's parenthetical counts.
    const { frame, x, y } = fixture('codex-0.156.1-idle-empty');
    const bullet = withProse(frame, /^› /u).replace(
      /^ {2}Codex prints .*$/mu,
      '• I pressed esc to interrupt it, then 1.2k tokens · later it was idle',
    );

    // Act / Assert
    should(read(bullet, x, y)).deepEqual({ ready: true, idle: true, work: 'none' });
  });

  it('should still read a modal with no composer under it as not ready, wherever its words sit', () => {
    // Arrange — a sign-in screen draws no composer, so the whole frame is the harness's.
    const signIn = [
      '',
      ' Welcome to Claude Code',
      '',
      ' Select login method:',
      '   Sign in with your account',
      '',
    ].join('\n');

    // Act / Assert
    should({ ready: promptIsReady(signIn), idle: idlePromptShown(signIn) }).deepEqual({ ready: false, idle: false });
  });

  it('should still read a blocker that touches the composer from above, or stands under Codex’s, as not ready', () => {
    // Arrange — a modal's question sits right on its own prompt; Codex's lone `›` proves too little to skip what is under it.
    const touching = ['Paste the code to sign in:', '─'.repeat(40), '❯ ', '─'.repeat(40)].join('\n');
    const { frame, x, y } = fixture('codex-0.156.1-idle-empty');

    // Act / Assert
    should([promptIsReady(touching), idlePromptShown(touching)]).deepEqual([false, false]);
    should(promptIsReady(`${frame.trimEnd()}\n  press enter to continue`, y, x)).be.false();
  });

  it('should read an idle Claude pane as ready when its name, its draft or its status line says a trap word', () => {
    // Arrange — the rule above the box carries the session's name, in two shapes: set into the rule, or filling it from the left.
    const said = ['● To read the forum you have to sign in again.', '', '✻ Crunched for 1m 32s', ''];
    const rule = '─'.repeat(60);
    const screen = (above: string, draft = '❯ ', under = '  ⏵⏵ bypass permissions on') =>
      [...said, above, draft, rule, under].join('\n');
    const names = [
      `${'─'.repeat(20)} [Garden] GitHub Sign In ─`,
      ' [2 messages, oldest first] [1/2 · log in … ─',
      rule,
    ];

    // Act / Assert
    for (const name of names)
      should([name, ...Object.values(read(screen(name), 2, 5))]).deepEqual([name, true, true, 'none']);
    should(promptIsReady(screen(rule, '❯ ', '  📂 garden log in page │ 🌿 sign in'), 5, 2)).be.true();
    should(idlePromptShown(screen(rule, '❯ then sign in to the forum'))).be.true();
  });

  it('should read the whole screen when the row above the prompt only ends like a rule, with none under the box', () => {
    // Act / Assert
    should(idlePromptShown(['Sign in', '', ' a row that ends so ─', '❯ ', '', '  Continue'].join('\n'))).be.false();
    // A rule above alone proves the box as before, but what stands under it is still read.
    should(idlePromptShown(['Hi', '', '─'.repeat(40), '❯ ', '', '  press enter to continue'].join('\n'))).be.false();
    // A prompt in the frame's second row under no rule proves nothing, whatever rule comes later.
    should(idlePromptShown(['Sign in', '❯ Continue', '─'.repeat(40)].join('\n'))).be.false();
  });

  it('should still read the one-shot auto-mode dialog as not ready: its `❯ Yes` row proves no composer', () => {
    // Act / Assert
    should({ ready: promptIsReady(AUTO_NUDGE), idle: idlePromptShown(AUTO_NUDGE) }).deepEqual({
      ready: false,
      idle: false,
    });
  });
});

describe('an open structured-question form', () => {
  const FORM = readFileSync(
    join(import.meta.dir, '../../../fixtures/composer/claude-2.1.327-question-form-queued.txt'),
    'utf8',
  );

  it('should be read on the real Claude frame that draws a queued message above it', () => {
    should(paneShowsQuestionForm(FORM)).equal(QUESTION_FORM_SAYS);
  });

  it("should be read on Codex's footer and Claude's review page (the line shapes, not a capture)", () => {
    should(paneShowsQuestionForm('Question 1/2\n\ntab to add notes | enter to submit answer | esc to interrupt')).equal(
      QUESTION_FORM_SAYS,
    );
    should(
      paneShowsQuestionForm('Review your answers\n\n ● Which colour?\n   → Red\n\n❯ 1. Submit answers\n  2. Cancel'),
    ).equal(QUESTION_FORM_SAYS);
  });

  it('should not be read on an idle composer, prose quoting a footer, or a footer that scrolled away', () => {
    const idle = ['────────', '❯ tha tios fine*', '────────', '  ⏵⏵ bypass permissions on'].join('\n');
    const prose = [
      '● The footer reads "Enter to select · ↑/↓ to navigate · Esc to cancel" at the bottom.',
      '────',
      '❯ ',
      '────',
    ].join('\n');
    const scrolled = ['Enter to select · ↑/↓ to navigate · Esc to cancel', '● Answered.', 'a', 'b', '❯ '].join('\n');

    should(paneShowsQuestionForm(idle)).be.undefined();
    should(paneShowsQuestionForm(prose)).be.undefined();
    should(paneShowsQuestionForm(scrolled)).be.undefined();
  });

  it('3449 r1: should be read on every recorded Claude and Codex form page, and on none of the closed ones', () => {
    const FORMS = join(import.meta.dir, '../../../../../conversation/tests/fixtures/question-forms');
    const pages = [
      ...readdirSync(FORMS).filter(name => name.endsWith('.txt') && !name.endsWith('.history.txt')),
      ...['fresh', 'mismatch', 'partial'].flatMap(dir =>
        readdirSync(join(FORMS, 'claude-2.1.281-tabs4', dir)).map(name => join('claude-2.1.281-tabs4', dir, name)),
      ),
    ];
    // The three frames recorded after the form closed (the composer is back).
    const closed = new Set(
      ['fresh/010.txt', 'mismatch/014.txt', 'partial/006.txt'].map(name => `claude-2.1.281-tabs4/${name}`),
    );
    should(pages.length).be.above(30);
    for (const page of pages)
      should(paneShowsQuestionForm(readFileSync(join(FORMS, page), 'utf8'))).equal(
        closed.has(page) ? undefined : QUESTION_FORM_SAYS,
        page,
      );
  });

  it('3449 r1: should be read on the footer as a narrow pane wraps it and as vim mode and an editor hint reshape it', () => {
    const rows = (...footer: string[]) => ['❯ 1. Red', '  3. Type something.', '', ...footer].join('\n');
    const shapes = [
      ['Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in Nano · Esc to cancel'],
      ['Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in', 'Nano · Esc to cancel'],
      ['-- INSERT -- Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim'],
      ['-- INSERT -- Enter to select · Tab/Arrow keys to navigate'],
      ['Enter to select · Tab/Arrow keys to navigate · Esc to', 'cancel'],
      // 3449 fix4: Claude 2.1.327 with vim mode draws a middot after the mode label (recorded, r4).
      ['-- INSERT -- · Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim'],
      ['-- INSERT -- · Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in nano'],
      ['-- INSERT -- · Enter to select · ↑/↓ (or Tab/Arrow keys) to navigate · ctrl+g to edit in Vim'],
      ['-- INSERT -- · Enter', 'to select ·', 'Tab/Arrow keys to', 'navigate · ctrl+g to', 'edit in nano'],
      ['-- INSERT -- · Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in nano · Esc to cancel'],
    ];

    for (const footer of shapes) should(paneShowsQuestionForm(rows(...footer))).equal(QUESTION_FORM_SAYS, footer[0]);
    should(
      paneShowsQuestionForm(rows('The footer says Enter to select · Tab/Arrow keys to navigate here')),
    ).be.undefined();
  });

  it('3449 r2: should be read on the footer wrapped early, the navigation hint split across rows as at 40 columns', () => {
    const rows = (...footer: string[]) => ['❯ 1. Red', '  3. Type something.', '', ...footer].join('\n');
    const shapes = [
      ['Enter to select · Tab/Arrow keys to', 'navigate · Esc to cancel'],
      ['Enter to select · Tab/Arrow keys to navi', 'gate · Esc to cancel'],
      ['Enter to select · Tab/Arrow', 'keys to navigate · Esc to', 'cancel'],
      ['Enter to select ·', 'Tab/Arrow keys to navigate ·', 'Esc to cancel'],
      ['-- INSERT -- Enter to select · ↑/↓ to', 'navigate · ctrl+g to edit in Vim'],
    ];

    for (const footer of shapes)
      should(paneShowsQuestionForm(rows(...footer))).equal(QUESTION_FORM_SAYS, footer.join(' / '));
    // Rows a blank row sets apart are not one footer, and the composer's rule below a wrapped footer still rules it out.
    should(
      paneShowsQuestionForm(rows('Enter to select · Tab/Arrow keys to', '', 'navigate · Esc to cancel')),
    ).be.undefined();
    should(
      paneShowsQuestionForm(
        ['● Done.', '────────', '❯ Enter to select · Tab/Arrow keys to', '  navigate · Esc to cancel', '────────'].join(
          '\n',
        ),
      ),
    ).be.undefined();
  });

  it('3449 r1: should not be read on form words typed into a composer: the composer’s own rule sits below them', () => {
    const composer = (...draft: string[]) =>
      ['● Done.', '────────', ...draft, '────────', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');

    should(paneShowsQuestionForm(composer('❯ one thing', '  Ready to submit your answers?'))).be.undefined();
    should(
      paneShowsQuestionForm(composer('❯ Ready to submit your answers?', '  ❯ 1. Submit answers', '  2. Cancel')),
    ).be.undefined();
    should(
      paneShowsQuestionForm(composer('❯ x', '  Enter to select · ↑/↓ to navigate · Esc to cancel')),
    ).be.undefined();
    should(paneShowsQuestionForm('› note\n  enter to submit answer\n\n  ? for shortcuts')).be.undefined();
  });

  it('3449 fix4: should read the review page by its heading and its Submit / Cancel choices ending the frame', () => {
    const review = (...below: string[]) =>
      [
        '────────',
        '←  ☒ Colour  ☒ Size  ✔ Submit  →',
        '',
        'Review your answers',
        '',
        ' ● Which colour?',
        '   → Red',
        ' ● Which size?',
        '   → Small',
        '',
        ...below,
      ].join('\n');

    should(paneShowsQuestionForm(review('❯ 1. Submit answers', '  2. Cancel', ''))).equal(QUESTION_FORM_SAYS);
    should(paneShowsQuestionForm(review('  1. Submit answers', '❯ 2. Cancel'))).equal(QUESTION_FORM_SAYS);
    should(
      paneShowsQuestionForm(review('Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel')),
    ).equal(QUESTION_FORM_SAYS);
    // The heading alone, or choices without it, are not the page.
    should(paneShowsQuestionForm(review('Nothing else'))).be.undefined();
    should(paneShowsQuestionForm('● ok\n\n❯ 1. Submit answers\n  2. Cancel')).be.undefined();
  });

  it('3449 fix4: should not read the review heading or its choices quoted in a transcript or typed into a composer', () => {
    const quote = ['● The page said:', '  Review your answers', '  ❯ 1. Submit answers', '    2. Cancel'];
    const composer = (...draft: string[]) =>
      ['● Done.', '────────', ...draft, '────────', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');

    should(
      paneShowsQuestionForm([...quote, '────────', '❯ ', '────────', '  ⏵⏵ bypass permissions on'].join('\n')),
    ).be.undefined();
    should(
      paneShowsQuestionForm(composer('❯ Review your answers', '  ❯ 1. Submit answers', '  2. Cancel')),
    ).be.undefined();
    should(paneShowsQuestionForm(composer('❯ x', '  Review your answers'))).be.undefined();
  });

  it('3449 fix5: should read the review page a short pane clips: Cancel cut off, then the heading too', () => {
    const answers = [' ● Which colour?', '   → Red', ' ● Which size?', '   → Small', '', '❯ 1. Submit answers'];
    // Claude 2.1.327 at 8 rows: the heading is the top row and `2. Cancel` is cut off below.
    should(paneShowsQuestionForm(['Review your answers', '', ...answers].join('\n'))).equal(QUESTION_FORM_SAYS);
    // At 5 rows the heading is cut as well.
    should(paneShowsQuestionForm(answers.slice(1).join('\n'))).equal(QUESTION_FORM_SAYS);
    // The older 2.1.281 frame with its heading scrolled out: the question line, Submit and Cancel.
    should(
      paneShowsQuestionForm(['Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel', ''].join('\n')),
    ).equal(QUESTION_FORM_SAYS);
    // Not clipped, not a page: a rule above the choice, or choices with anything after them.
    should(paneShowsQuestionForm(['────────', ...answers.slice(1)].join('\n'))).be.undefined();
    should(paneShowsQuestionForm([...answers, '  2. Cancel', '  3. Chat about this'].join('\n'))).be.undefined();
  });

  it('3449 fix5: should still not read a clipped-looking choice quoted in a draft or transcript', () => {
    const composer = (...draft: string[]) =>
      ['● Done.', '────────', ...draft, '────────', '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');

    should(paneShowsQuestionForm(composer('❯ x', '  ❯ 1. Submit answers'))).be.undefined();
    should(paneShowsQuestionForm(composer('❯ Ready to submit your answers?', '  ❯ 1. Submit answers'))).be.undefined();
    should(
      paneShowsQuestionForm(
        ['● The page said', '  Ready to submit your answers?', '  ❯ 1. Submit answers', '', '❯ '].join('\n'),
      ),
    ).be.undefined();
  });

  it('3449 r3: should not be read on form words with anything drawn below them, whatever the harness', () => {
    const codexIdle = (...quote: string[]) =>
      ['• It said:', ...quote, '', '› Ask Codex to do anything', '', '  gpt-5 default · ~/work'].join('\n');

    should(paneShowsQuestionForm(codexIdle('  Ready to submit your answers?', '  1. Submit answers'))).be.undefined();
    should(
      paneShowsQuestionForm(codexIdle('Enter to select · Tab/Arrow keys to navigate · Esc to cancel')),
    ).be.undefined();
    should(
      paneShowsQuestionForm(codexIdle('Enter to select · Tab/Arrow keys to navigate and wraps at 40', 'columns.')),
    ).be.undefined();
    // The footer must be read whole: words after the navigation hint are not one of its shapes.
    should(
      paneShowsQuestionForm('❯ 1. Red\n\nEnter to select · Tab/Arrow keys to navigate and wraps at 40'),
    ).be.undefined();
  });

  it('should stay the question service’s, never a harness dialog the turn look reads as stuck', () => {
    should(paneBlockingPrompt(FORM)).be.undefined();
  });
});
