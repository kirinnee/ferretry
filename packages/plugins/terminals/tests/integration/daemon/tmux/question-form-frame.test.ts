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
import { QUESTION_FORM_SAYS } from '../../../../daemon/lib/tmux/pane.ts';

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

/** The recorded form asking a question whose words are a startup dialog's. */
function askingInStartupWords(shown: Shown): Shown {
  return { ...shown, visible: shown.visible.replace('Which colour?', 'Choose the text style for the banner?') };
}

/**
 * An ORDINARY composer (no form) whose draft's second line is `Ready to submit your answers?`: the queued line of the
 * recorded frame, now the person's draft, with that line under it, the composer's rule and its status row.
 */
function draftQuotingTheReviewLine(shown: Shown): Shown {
  const lines = shown.visible.split('\n');
  const queued = lines.findIndex(line => line.includes(QUEUED));
  const rule = lines.find((line, index) => index > queued && line.startsWith('──')) ?? '';
  const second = '  Ready to submit your answers?';
  return {
    visible: [...lines.slice(0, queued + 1), second, rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle)', ''].join(
      '\n',
    ),
    cursor: `${second.length}|${queued + 1}`,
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
      ['-- INSERT -- Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim'],
      ['-- INSERT -- Enter to select · Tab/Arrow keys to navigate'],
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
