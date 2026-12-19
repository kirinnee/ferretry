import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { ComposerActs } from '../../../../daemon/adapters/tmux/composer-acts.ts';
import { PaneNotReadyError, TmuxPaneDelivery } from '../../../../daemon/adapters/tmux/pane-delivery.ts';
import { TmuxPaneQueue } from '../../../../daemon/adapters/tmux/pane-queue.ts';
import { ComposerUnreadableError } from '../../../../daemon/adapters/tmux/composer-fill.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../../../daemon/lib/tmux/contracts.ts';
import { TmuxController } from '../../../../daemon/lib/tmux/controller.ts';
import { type DeliveryFrame, nextReadinessStep } from '../../../../daemon/lib/tmux/delivery.ts';
import { paneShowsQuestionForm, QUESTION_FORM_SAYS } from '../../../../daemon/lib/tmux/pane.ts';
import { startupDialogAction } from '../../../../daemon/lib/tmux/startup.ts';

/**
 * An open AskUserQuestion form on a REAL pane (Claude Code 2.1.327, 120x40): a message sent mid-turn waited in Claude's
 * own queue, and when the turn opened the form Claude drew it as `❯ tha tios fine*` right above the form's rule — the
 * shape of a composer holding a draft. 4.x pressed Enter at it and answered the question for the owner.
 */
const FIXTURES = join(import.meta.dir, '../../../fixtures/composer');
const FORM = 'claude-2.1.327-question-form-queued';
const QUEUED = 'tha tios fine*';
const SESSION = 'fy-session-1';

interface Shown {
  readonly visible: string;
  readonly cursor: string;
}

function recorded(name: string): Shown {
  return {
    visible: readFileSync(join(FIXTURES, `${name}.txt`), 'utf8'),
    cursor: readFileSync(join(FIXTURES, `${name}.cursor`), 'utf8').trim(),
  };
}

/** The same pane once the form has closed: its rows are gone, the queued line is an ordinary composer. */
function closed(shown: Shown): Shown {
  const lines = shown.visible.split('\n');
  const queued = lines.findIndex(line => line.includes(QUEUED));
  const cut = lines.findIndex((line, index) => index > queued && line.startsWith('──'));
  should(cut).be.above(queued);
  return { visible: lines.slice(0, cut + 1).join('\n'), cursor: shown.cursor };
}

/** The recorded form with its footer row drawn another way (4.x PR 3446's variants): `rows` replace the one footer row. */
function footerDrawnAs(shown: Shown, ...rows: string[]): Shown {
  const lines = shown.visible.split('\n');
  const footer = lines.findIndex(line => line.startsWith('Enter to select'));
  should(footer).be.above(0);
  return { visible: [...lines.slice(0, footer), ...rows, ...lines.slice(footer + 1)].join('\n'), cursor: shown.cursor };
}

/** The recorded 2.1.327 footer row, as Claude drew it at 120 columns. */
const FOOTER = 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel';

/** A row wrapped at `width` columns: `words` breaks between words (as Claude lays out), `hard` mid-word (as a terminal does). */
function wrapped(row: string, width: number, mode: 'words' | 'hard'): string[] {
  if (mode === 'hard')
    return Array.from({ length: Math.ceil(row.length / width) }, (_, at) => row.slice(at * width, (at + 1) * width));
  const rows: string[] = [];
  for (const word of row.split(' ')) {
    const last = rows.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= width) rows[rows.length - 1] = `${last} ${word}`;
    else rows.push(word);
  }
  return rows;
}

/**
 * An idle Claude composer (nothing typed) under a transcript that quotes the theme picker's heading, as a row of its own
 * and followed by an earlier message of the person's that starts with a numbered item (drawn `❯ 1. …` in the transcript).
 */
function idleUnderQuotedThemeHeading(): Shown {
  const rule = '─'.repeat(120);
  const visible = [
    '● The first-run screen said:',
    '',
    '  Choose the text style that looks best with your terminal',
    '',
    '❯ 1. pick dark mode for me',
    '',
    '● Done.',
    '',
    rule,
    '❯ ',
    rule,
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
    '',
  ].join('\n');
  return { visible, cursor: '2|9' };
}

/** The recorded form asking a question whose words are a startup dialog's. */
function askingInStartupWords(shown: Shown): Shown {
  return { ...shown, visible: shown.visible.replace('Which colour?', 'Choose the text style for the banner?') };
}

/**
 * An ORDINARY composer (no form) whose draft's second line is `Ready to submit your answers?`: the queued line of the
 * recorded frame, now the person's draft, with that line under it, the composer's rule and its status row.
 */
function draftQuotingTheReviewLine(shown: Shown, quote = 'Ready to submit your answers?'): Shown {
  const lines = shown.visible.split('\n');
  const queued = lines.findIndex(line => line.includes(QUEUED));
  const rule = lines.find((line, index) => index > queued && line.startsWith('──')) ?? '';
  const second = `  ${quote}`;
  return {
    visible: [...lines.slice(0, queued + 1), second, rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle)', ''].join(
      '\n',
    ),
    cursor: `${second.length}|${queued + 1}`,
  };
}

/** The recorded form with the review page Claude 2.1.327 draws for a two-question form: no "Ready to submit" line. */
function reviewPageDrawn(shown: Shown): Shown {
  const lines = shown.visible.split('\n');
  const rule = lines.findIndex(
    (line, index) => index > lines.findIndex(row => row.includes(QUEUED)) && line.startsWith('──'),
  );
  should(rule).be.above(0);
  return {
    visible: [
      ...lines.slice(0, rule + 1),
      '←  ☒ Colour  ☒ Size  ✔ Submit  →',
      '',
      'Review your answers',
      '',
      ' ● Which colour?',
      '   → Red',
      ' ● Which size?',
      '   → Small',
      '',
      '❯ 1. Submit answers',
      '  2. Cancel',
      '',
    ].join('\n'),
    cursor: shown.cursor,
  };
}

/** A pane that shows one frame and records every command: a read is `display-message`/`capture-pane`, all else writes. */
class FramePane implements TmuxCommandPort {
  readonly calls: Array<readonly string[]> = [];
  constructor(public shown: Shown) {}
  advance(): void {}
  writes(): Array<readonly string[]> {
    return this.calls.filter(call => !['display-message', 'capture-pane', 'has-session'].includes(call[0] ?? ''));
  }
  enters(): number {
    return this.calls.filter(call => call[0] === 'send-keys' && call.at(-1) === 'Enter').length;
  }
  async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
    this.calls.push(argv);
    const command = argv[0];
    const [x, y] = this.shown.cursor.split('|');
    if (command === 'display-message') return { code: 0, stdout: `0||${x}|${y}|40|120\n`, stderr: '' };
    if (command === 'capture-pane') return { code: 0, stdout: this.shown.visible, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  }
}

/** No real waiting: a sleep only moves the pane's (idle) clock. */
const sleeper = (pane: FramePane) => async (_milliseconds: number) => pane.advance();

describe('an open structured-question form holding a queued message', () => {
  it('should be observed as a blocking question, so no path takes the pane as finishable', async () => {
    // Arrange
    const pane = new FramePane(recorded(FORM));

    // Act
    const seen = await new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane)).observe();

    // Assert
    should(seen.blockingPrompt).equal(QUESTION_FORM_SAYS);
    should(pane.writes()).be.empty();
  });

  it('should press no key and type nothing on a first send', async () => {
    // Arrange
    const pane = new FramePane(recorded(FORM));
    const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane), { readinessAttempts: 3 });

    // Act
    const failure = await delivery.deliver(SESSION, 'a fresh message').then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should(failure).be.instanceOf(PaneNotReadyError);
    should(pane.writes()).be.empty();
  });

  it('should press no key and type nothing on a retry of that send', async () => {
    // Arrange
    const pane = new FramePane(recorded(FORM));
    const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane), { readinessAttempts: 3 });

    // Act
    for (let retry = 0; retry < 3; retry += 1)
      await delivery.deliver(SESSION, 'a fresh message').catch(() => undefined);

    // Assert
    should(pane.writes()).be.empty();
  });

  it('should type nothing into the busy queue', async () => {
    // Arrange
    const pane = new FramePane(recorded(FORM));
    const queue = new TmuxPaneQueue(new TmuxController(pane), sleeper(pane));

    // Act
    const failure = await queue.queue(SESSION, 'a fresh message').then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should(failure).be.instanceOf(ComposerUnreadableError);
    should(pane.writes()).be.empty();
  });

  it('should hold stranded text as queued: no resubmit Enter, no erase, strict or not', async () => {
    // Arrange
    const pane = new FramePane(recorded(FORM));
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));

    // Act
    const held = await acts.heldAt(QUEUED);
    const submitted = await acts.submitComposer(QUEUED);
    const strict = await acts.submitComposer(QUEUED, true);
    const cleared = await acts.clearComposer(QUEUED);

    // Assert
    should(held).equal('queue');
    should(submitted).equal('absent');
    should(strict).equal('absent');
    should(cleared).equal('stuck');
    should(pane.writes()).be.empty();
  });

  it('3449 r1: should read the form, and press nothing, with its footer wrapped by a narrow pane or reshaped by vim mode', async () => {
    const shapes = [
      ['Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in', 'Nano · Esc to cancel'],
      ['-- INSERT -- · Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim'],
      ['-- INSERT -- · Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in nano'],
    ];
    for (const rows of shapes) {
      // Arrange
      const pane = new FramePane(footerDrawnAs(recorded(FORM), ...rows));
      const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));

      // Act
      const seen = await acts.observe();
      const held = await acts.heldAt(QUEUED);
      const submitted = await acts.submitComposer(QUEUED);
      const cleared = await acts.clearComposer(QUEUED);

      // Assert
      should(seen.blockingPrompt).equal(QUESTION_FORM_SAYS, rows.join(' / '));
      should(held).equal('queue');
      should(submitted).equal('absent');
      should(cleared).equal('stuck');
      should(pane.writes()).be.empty();
    }
  });

  it('3449 r2: should read the form, and press nothing, with its footer wrapped anywhere by a pane 30 to 60 columns wide', async () => {
    for (const width of [30, 40, 50, 60]) {
      for (const mode of ['words', 'hard'] as const) {
        // Arrange — at 40 columns the navigation hint itself spans two rows; the 60-column footer fits on one.
        const rows = wrapped(FOOTER, width, mode);
        should(rows.length > 1).equal(width < FOOTER.length);
        const pane = new FramePane(footerDrawnAs(recorded(FORM), ...rows));
        const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));
        const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane), { readinessAttempts: 3 });

        // Act
        const seen = await acts.observe();
        const held = await acts.heldAt(QUEUED);
        const submitted = await acts.submitComposer(QUEUED);
        const cleared = await acts.clearComposer(QUEUED);
        const sent = await delivery.deliver(SESSION, 'a fresh message').then(
          () => undefined,
          (error: unknown) => error,
        );

        // Assert
        const label = `${width} columns, ${mode}: ${rows.join(' / ')}`;
        should(seen.blockingPrompt).equal(QUESTION_FORM_SAYS, label);
        should(held).equal('queue', label);
        should(submitted).equal('absent', label);
        should(cleared).equal('stuck', label);
        should(sent).be.instanceOf(PaneNotReadyError);
        should(pane.writes()).be.empty();
      }
    }
  });

  it('3449 r2: should read an idle composer under a quoted theme heading as ready, with no dialog to wait on', async () => {
    // Arrange
    const pane = new FramePane(idleUnderQuotedThemeHeading());
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));

    // Act
    const seen = await acts.observe();

    // Assert — nothing holds the send: Mailbox would otherwise wait on a "dialog" for as long as the quote stays in view.
    should(seen.promptReady).be.true();
    should(seen.blockingPrompt).be.undefined();
  });

  it('3449 r1: should answer no startup dialog read off a question: no startup key at an open form', async () => {
    // Arrange — the form's question quotes the theme picker's heading.
    const pane = new FramePane(askingInStartupWords(recorded(FORM)));
    const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane), { readinessAttempts: 3 });

    // Act
    const failure = await delivery.deliver(SESSION, 'a fresh message').then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should(failure).be.instanceOf(PaneNotReadyError);
    should(pane.writes()).be.empty();
  });

  it('3449 r1: should keep "Ready to submit your answers?" typed into a composer an ordinary draft that submits', async () => {
    // Arrange
    const shown = draftQuotingTheReviewLine(recorded(FORM));
    const pane = new FramePane(shown);
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane), {
      clearMargin: 2,
      submitPolls: 1,
      pollMs: 1,
    });
    const draft = `${QUEUED}\nReady to submit your answers?`;

    // Act
    const seen = await acts.observe();
    const held = await acts.heldAt(draft);
    await acts.submitComposer(draft);

    // Assert
    should(seen.blockingPrompt).be.undefined();
    should(held).equal('composer');
    should(pane.enters()).equal(1);
  });

  it('should resume once the form is gone: the same text is then a draft an Enter may submit', async () => {
    // Arrange
    const pane = new FramePane(recorded(FORM));
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane), {
      clearMargin: 2,
      submitPolls: 1,
      pollMs: 1,
    });
    should(await acts.submitComposer(QUEUED)).equal('absent');
    should(pane.enters()).equal(0);

    // Act
    pane.shown = closed(recorded(FORM));
    const heldAfter = await acts.heldAt(QUEUED);
    await acts.submitComposer(QUEUED);

    // Assert
    should(heldAfter).equal('composer');
    should(pane.enters()).equal(1);
  });
});

/**
 * Claude 2.1.327's footer with vim mode on, cursor on "Type something", as recorded in the r4 reviews: a middot after
 * `-- INSERT --`. A 20-column pane (the narrowest the terminal allows) wraps it onto five rows.
 */
const VIM_FOOTER = '-- INSERT -- · Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim';
const VIM_FOOTER_NANO = '-- INSERT -- · Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in nano';

/** Claude's footer quoted in a message, as Codex wraps it onto two rows. */
const QUOTED_FOOTER = ['Enter to select · Tab/Arrow keys to', 'navigate · Esc to cancel'];

/**
 * A recorded Codex frame with `rows` drawn in place of row `at` (`drop` rows replaced), the frame keeping its height:
 * the extra rows come out of the empty rows under the status row, then out of the blank rows above `at`. The cursor keeps
 * its column and follows the composer's `›` row (the last one).
 */
function codexFrame(name: string, at: number, drop: number, rows: readonly string[]): Shown {
  const shown = recorded(name);
  const lines = shown.visible.split('\n');
  const spliced = [...lines.slice(0, at), ...rows, ...lines.slice(at + drop)];
  let extra = spliced.length - lines.length;
  const lastDrawn = spliced.findLastIndex(line => line !== '');
  for (let index = spliced.length - 1; extra > 0 && index > lastDrawn; index -= 1, extra -= 1) spliced.splice(index, 1);
  for (let index = at - 1; extra > 0 && index > 2; index -= 1)
    if (spliced[index] === '') {
      spliced.splice(index, 1);
      extra -= 1;
    }
  const [x] = shown.cursor.split('|');
  return { visible: spliced.join('\n'), cursor: `${x}|${spliced.findLastIndex(line => line.startsWith('›'))}` };
}

/** The 0.163 composer row (36) holding a draft whose later rows quote Claude's footer; the cursor at its end. */
function codexDraftQuotingFooter(): Shown {
  const rows = ['› Note the footer:', ...QUOTED_FOOTER.map(row => `  ${row}`)];
  const shown = codexFrame('codex-0.163.0-idle-typed', 36, 1, rows);
  const lines = shown.visible.split('\n');
  const last = lines.findIndex(line => line === `  ${QUOTED_FOOTER[1]}`);
  return { ...shown, cursor: `${(lines[last] as string).length}|${last}` };
}

/** The 0.166 idle composer under an agent reply that quotes Claude's footer (the rows above `› Ask Codex …`). */
function codexIdleUnderQuotedFooter(): Shown {
  return codexFrame('codex-0.166.0-started-idle', 6, 1, [
    '• The Claude form footer reads:',
    ...QUOTED_FOOTER.map(row => `  ${row}`),
    '',
  ]);
}

/**
 * The 0.166 idle composer under a transcript about the theme picker: its heading indented in the agent's reply, the
 * person's earlier `› 1. pick dark mode for me`, and the agent's answer.
 */
function codexIdleUnderQuotedTheme(): Shown {
  return codexFrame('codex-0.166.0-started-idle', 6, 1, [
    '• The first-run screen read:',
    '',
    '  Select theme',
    '',
    '› 1. pick dark mode for me',
    '',
    '• Dark mode it is.',
    '',
  ]);
}

/**
 * A pane that moves through frames as a harness would: `typed` once anything is written into the composer, `sent` once
 * Enter is pressed. Every write is recorded.
 */
class ScriptedPane implements TmuxCommandPort {
  readonly calls: Array<readonly string[]> = [];
  shown: Shown;
  constructor(
    idle: Shown,
    private readonly typed: Shown,
    private readonly sent: Shown,
  ) {
    this.shown = idle;
  }
  advance(): void {}
  enters(): number {
    return this.calls.filter(call => call[0] === 'send-keys' && call.at(-1) === 'Enter').length;
  }
  async execute(argv: readonly string[]): Promise<TmuxCommandResult> {
    this.calls.push(argv);
    const command = argv[0];
    if (command === 'send-keys' && argv.at(-1) === 'Enter') this.shown = this.sent;
    else if (command === 'paste-buffer' || (command === 'send-keys' && argv.includes('-l'))) this.shown = this.typed;
    const [x, y] = this.shown.cursor.split('|');
    if (command === 'display-message') return { code: 0, stdout: `0||${x}|${y}|40|120\n`, stderr: '' };
    if (command === 'capture-pane') return { code: 0, stdout: this.shown.visible, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  }
}

describe('3449 fix4: the real Claude 2.1.327 layouts the r4 reviews recorded', () => {
  it('should press nothing at the review page drawn with no "Ready to submit" line, queued message above', async () => {
    // Arrange
    const pane = new FramePane(reviewPageDrawn(recorded(FORM)));
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));
    const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane), { readinessAttempts: 3 });

    // Act
    const seen = await acts.observe();
    const held = await acts.heldAt(QUEUED);
    const submitted = await acts.submitComposer(QUEUED);
    const cleared = await acts.clearComposer(QUEUED);
    const sent = await delivery.deliver(SESSION, 'a fresh message').then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should(seen.blockingPrompt).equal(QUESTION_FORM_SAYS);
    should(held).equal('queue');
    should(submitted).equal('absent');
    should(cleared).equal('stuck');
    should(sent).be.instanceOf(PaneNotReadyError);
    should(pane.writes()).be.empty();
  });

  it('should press nothing at the vim free-text footer at 120 and 20 columns, with and without the editor hint', async () => {
    for (const footer of [VIM_FOOTER, VIM_FOOTER_NANO]) {
      for (const width of [120, 20]) {
        // Arrange
        const rows = wrapped(footer, width, 'words');
        const pane = new FramePane(footerDrawnAs(recorded(FORM), ...rows));
        const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));

        // Act
        const seen = await acts.observe();
        const held = await acts.heldAt(QUEUED);
        const submitted = await acts.submitComposer(QUEUED);

        // Assert
        should(seen.blockingPrompt).equal(QUESTION_FORM_SAYS, rows.join(' / '));
        should(held).equal('queue');
        should(submitted).equal('absent');
        should(pane.writes()).be.empty();
      }
    }
  });

  it("should deliver, Enter included, a draft quoting the review heading or the vim footer, under the composer's own rule", async () => {
    for (const quote of ['Review your answers', VIM_FOOTER]) {
      // Arrange
      const pane = new FramePane(draftQuotingTheReviewLine(recorded(FORM), quote));
      const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane), {
        clearMargin: 2,
        submitPolls: 1,
        pollMs: 1,
      });
      const draft = `${QUEUED}\n${quote}`;

      // Act
      const seen = await acts.observe();
      const held = await acts.heldAt(draft);
      await acts.submitComposer(draft);

      // Assert
      should(seen.blockingPrompt).be.undefined();
      should(held).equal('composer');
      should(pane.enters()).equal(1);
    }
  });

  it('should read an idle composer under a transcript quoting the review page as ready, with no form', async () => {
    // Arrange
    const rule = '─'.repeat(120);
    const visible = [
      '● The page said:',
      '',
      '  Review your answers',
      '  ❯ 1. Submit answers',
      '    2. Cancel',
      '',
      rule,
      '❯ ',
      rule,
      '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
      '',
    ].join('\n');
    const pane = new FramePane({ visible, cursor: '2|7' });
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));

    // Act
    const seen = await acts.observe();

    // Assert
    should(seen.promptReady).be.true();
    should(seen.blockingPrompt).be.undefined();
  });
});

describe('3449 r3: a form is read by its structure and its harness, never by its words', () => {
  it('should read the form, and press nothing, with its footer wrapped at every width from 20 to 60 columns, vim footer included', async () => {
    for (const footer of [FOOTER, VIM_FOOTER, VIM_FOOTER_NANO]) {
      for (const width of [20, 30, 40, 50, 60, 120]) {
        for (const mode of ['words', 'hard'] as const) {
          // Arrange — at 20 columns the vim footer takes five rows, its fifth the last letter of "Vim".
          const rows = wrapped(footer, width, mode);
          const pane = new FramePane(footerDrawnAs(recorded(FORM), ...rows));
          const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));

          // Act
          const seen = await acts.observe();
          const held = await acts.heldAt(QUEUED);
          const submitted = await acts.submitComposer(QUEUED);

          // Assert
          const label = `${width} columns, ${mode}: ${rows.join(' / ')}`;
          should(seen.blockingPrompt).equal(QUESTION_FORM_SAYS, label);
          should(held).equal('queue', label);
          should(submitted).equal('absent', label);
          should(pane.writes()).be.empty();
        }
      }
    }
  });

  it("should deliver, Enter included, a Codex draft quoting Claude's wrapped footer, and hold it as the composer's", async () => {
    // Arrange
    const draft = ['Note the footer:', ...QUOTED_FOOTER].join('\n');
    const typed = codexDraftQuotingFooter();
    const sent = codexFrame('codex-0.163.0-idle-empty', 5, 1, [
      '› review',
      '',
      '› Note the footer:',
      ...QUOTED_FOOTER.map(row => `  ${row}`),
    ]);
    const pane = new ScriptedPane(recorded('codex-0.163.0-idle-empty'), typed, sent);
    const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane as unknown as FramePane), {
      readinessAttempts: 3,
    });
    const holding = new FramePane(typed);
    const acts = new ComposerActs(new TmuxController(holding), SESSION, sleeper(holding), {
      clearMargin: 2,
      submitPolls: 1,
      pollMs: 1,
    });

    // Act
    await delivery.deliver(SESSION, draft);
    const seen = await acts.observe();
    const held = await acts.heldAt(draft);
    await acts.submitComposer(draft);

    // Assert
    should(pane.enters()).equal(1);
    should(seen.blockingPrompt).be.undefined();
    should(held).equal('composer');
    should(holding.enters()).equal(1);
  });

  it("should read a Codex idle composer under a reply quoting Claude's footer as ready, with no form, and deliver to it", async () => {
    // Arrange
    const idle = codexIdleUnderQuotedFooter();
    const typed = codexFrame('codex-0.166.0-started-idle', 6, 3, [
      '• The Claude form footer reads:',
      ...QUOTED_FOOTER.map(row => `  ${row}`),
      '',
      '› hello',
    ]);
    const lines = typed.visible.split('\n');
    const row = lines.indexOf('› hello');
    const pane = new ScriptedPane(idle, { ...typed, cursor: `7|${row}` }, idle);
    const acts = new ComposerActs(new TmuxController(new FramePane(idle)), SESSION, sleeper(new FramePane(idle)));
    const delivery = new TmuxPaneDelivery(new TmuxController(pane), sleeper(pane as unknown as FramePane), {
      readinessAttempts: 3,
    });

    // Act
    const seen = await acts.observe();
    await delivery.deliver(SESSION, 'hello');

    // Assert
    should(seen.promptReady).be.true();
    should(seen.blockingPrompt).be.undefined();
    should(pane.enters()).equal(1);
  });

  it('should hold no Codex send on a quoted theme heading over its idle composer, and press no startup key there', async () => {
    // Arrange
    const shown = codexIdleUnderQuotedTheme();
    const pane = new FramePane(shown);
    const acts = new ComposerActs(new TmuxController(pane), SESSION, sleeper(pane));
    const frame = { alive: true, dead: false, visible: shown.visible, promptReady: true } as unknown as DeliveryFrame;

    // Act
    const seen = await acts.observe();
    const steps = [nextReadinessStep(frame, new Map(), { harness: 'codex' }), nextReadinessStep(frame, new Map())];
    const actions = [startupDialogAction(shown.visible, { harness: 'codex' }), startupDialogAction(shown.visible)];

    // Assert
    should(seen.promptReady).be.true();
    should(seen.blockingPrompt).be.undefined();
    should(steps).deepEqual([{ kind: 'ready' }, { kind: 'ready' }]);
    should(actions).deepEqual([undefined, undefined]);
    should(pane.writes()).be.empty();
  });

  it("should still press Enter on Claude's real theme menu, and read no form or picker that a Codex pane cannot draw", () => {
    // Arrange
    const picker = [
      " Let's get started.",
      '',
      ' Choose the text style that looks best with your terminal',
      ' To change this later, run /theme',
      '',
      ' ❯ 1. Dark mode ✔',
      '   2. Light mode',
    ].join('\n');
    const form = recorded(FORM).visible;

    // Act
    const actual = [
      startupDialogAction(picker),
      startupDialogAction(picker, { harness: 'claude-code' }),
      startupDialogAction(picker, { harness: 'codex' }),
      paneShowsQuestionForm(form),
      paneShowsQuestionForm(form, 'claude-code'),
      paneShowsQuestionForm(form, 'codex'),
    ];

    // Assert
    should(actual).deepEqual([
      { kind: 'onboarding', keys: ['Enter'] },
      { kind: 'onboarding', keys: ['Enter'] },
      undefined,
      QUESTION_FORM_SAYS,
      QUESTION_FORM_SAYS,
      undefined,
    ]);
  });
});
