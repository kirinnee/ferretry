import { describe, it } from 'bun:test';
import should from 'should';
import { holdsExactly, TmuxSendTerminal } from '../../../../src/adapters/session/send/tmux-send-terminal.ts';
import { blockedByDialog, PaneStrandedError } from '../../../../src/adapters/tmux/pane-delivery.ts';
import { SendLandingUnconfirmed } from '../../../../src/lib/session/send/index.ts';
import { parseSessionId, type TmuxController } from '../../../../src/lib/index.ts';
import { type DeliveryFrame, promptIsReady, QUESTION_FORM_SAYS } from '../../../../src/lib/tmux/index.ts';
import { capture, terminalOverPane } from './real-pane.ts';

const ID = parseSessionId('session-1');

function frameOf(state: string): DeliveryFrame {
  const pane = capture(state);
  return { alive: true, dead: false, promptReady: promptIsReady(pane.visible, pane.cursorY, pane.cursorX), ...pane };
}

function terminalOver(state: string) {
  return terminalOverPane(capture(state));
}

describe('a composer parked under Codex 0.166’s `Waiting for startup` line', () => {
  it('is observed as startupParked with no draft, even though the text is drawn in the composer', async () => {
    for (const state of ['startup-queued-message', 'startup-queued-slash']) {
      const observed = await terminalOver(state).terminal.observe(ID);

      should(observed.startupParked).be.true();
      should(observed.promptReady).be.false();
      should(observed.draft).be.undefined();
    }
  });

  it('is an ordinary draft once the park was cancelled, and not parked at an idle composer', async () => {
    const cancelled = await terminalOver('startup-queued-cancelled').terminal.observe(ID);
    const idle = await terminalOver('startup-composer').terminal.observe(ID);

    should(cancelled.startupParked).be.false();
    should(cancelled.draft).equal('say hello');
    should(idle.startupParked).be.false();
    should(idle.draft).be.undefined();
  });

  it('is never a composer holding exactly the payload, so no daemon Enter is pressed into it', async () => {
    should(holdsExactly(frameOf('startup-queued-message'), 'say hello')).be.false();
    // The same text after the park was cancelled is a draft Enter may submit.
    should(holdsExactly(frameOf('startup-queued-cancelled'), 'say hello')).be.true();
  });

  it('&B153: in strict mode, holds only the whole text, re-wrapped at most', () => {
    should(holdsExactly(frameOf('startup-queued-cancelled'), 'say hello', true)).be.true();
    should(holdsExactly(frameOf('startup-queued-cancelled'), 'say\n  hello', true)).be.true();
    should(holdsExactly(frameOf('startup-queued-cancelled'), 'say hello there', true)).be.false();
    should(holdsExactly(frameOf('startup-queued-message'), 'say hello', true)).be.false();
  });

  it('presses no Enter and no C-u at it', async () => {
    const submit = terminalOver('startup-queued-message');
    const clear = terminalOver('startup-queued-message');

    should(await submit.terminal.submitComposer(ID, 'say hello')).equal('absent');
    should(await clear.terminal.clearComposer(ID, 'say hello')).equal('stuck');
    should(submit.keys).be.empty();
    should(clear.keys).be.empty();
  });
});

describe('Gasper 2026-12-15: a message queued above an open structured-question form', () => {
  // Claude Code 2.1.327, 120x40: a message sent mid-turn waits in Claude's own queue, and once the turn opens an
  // AskUserQuestion form Claude draws it as `❯ tha tios fine*` right above the form's rule — composer-shaped.
  const FORM = 'claude-2.1.327-question-form-queued';
  const QUEUED = 'tha tios fine*';

  it('is observed as a blocking question, so no send path takes the pane as finishable', async () => {
    const observed = await terminalOver(FORM).terminal.observe(ID);

    should(observed.blockingPrompt).equal(QUESTION_FORM_SAYS);
    should(observed.activeWork).be.false();
  });

  it('is never a composer holding exactly the payload', () => {
    should(holdsExactly(frameOf(FORM), QUEUED)).be.false();
    should(holdsExactly(frameOf(FORM), QUEUED, true)).be.false();
  });

  it('is held in the harness queue, never typed-and-unsent, so no nudge is ever due', async () => {
    should(await terminalOver(FORM).terminal.heldAt(ID, QUEUED)).equal('queue');
  });

  it('is a dialog to the deliver and queue Enter that follows a fill, so neither presses at it', () => {
    should(blockedByDialog(capture(FORM).visible)).be.true();
    should(blockedByDialog('────────\n❯ \n────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)')).be.false();
  });

  it('presses no key at the form: no Enter to pick an option, no C-u', async () => {
    const submit = terminalOver(FORM);
    const strict = terminalOver(FORM);

    should(await submit.terminal.submitComposer(ID, QUEUED)).equal('absent');
    should(await strict.terminal.submitComposer(ID, QUEUED, true)).equal('absent');
    should(submit.keys).be.empty();
    should(strict.keys).be.empty();
  });
});

describe('B188 a fill whose Enter left the text in the composer', () => {
  it('B188 PaneStrandedError becomes SendLandingUnconfirmed', async () => {
    // Typed and Enter pressed, text still in the box: typed-but-unproven, so the B144 watch can finish it.
    const terminal = new TmuxSendTerminal(
      {} as unknown as TmuxController,
      async () => 'pane',
      {
        deliver: async () => {
          throw new PaneStrandedError('Enter left the message in the composer');
        },
      } as never,
      {} as never,
      async () => undefined,
    );

    await should(terminal.deliver(ID, 'hello')).be.rejectedWith(SendLandingUnconfirmed);
  });
});
