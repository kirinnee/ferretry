import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { CLAUDE_DIALOG_RULES } from '../support/dialog-rules.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The owner's list of mechanical screens, through the REAL Warden subsystem and its dialog look: in a ferret the owner
 * drives, a listed screen (Claude's settings error: "dismissed") is answered while the ferret sits idle and nobody holds
 * it; a menu with options (a plan approval) gets no key and exactly one notice; a screen somebody holds gets neither.
 * Trust-folder is `not-yet` on base (no reader), so the settings screen stands for the list here.
 */

const DIALOG_TICK = 10_000;

const SETTINGS = {
  id: 'dlg-settings-0001',
  harness: 'claude',
  kind: 'settings-error',
  title: 'Settings Error',
  options: [
    { number: 1, label: 'Fix with Claude', grantsTrust: false },
    { number: 2, label: 'Exit and fix manually', grantsTrust: false },
    { number: 3, label: 'Continue without these settings', grantsTrust: false },
  ],
  escape: 'cancel',
};
/** A menu with options that no rule knows: a plan approval. */
const PLAN = {
  id: 'dlg-plan-0000001',
  harness: 'claude',
  kind: 'plan-approval',
  title: 'Ready to code?',
  options: [
    { number: 1, label: 'Yes, and auto-accept edits', grantsTrust: false },
    { number: 2, label: 'No, keep planning', grantsTrust: false },
  ],
  escape: 'cancel',
};

function world(options: {
  readonly mode: 'auto' | 'interactive';
  readonly screen: typeof SETTINGS;
  readonly person?: 'viewing' | 'typing';
}) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-19T18:00:00.000Z' });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), mode: options.mode, state: 'idle' });
  ferrets.setPrompt(ferretId('f1'), { dialog: options.screen } as never);

  const pane = { cursor: 1, gone: false, pressed: [] as string[] };
  const visible = (): string =>
    [
      '',
      `  ${options.screen.title}`,
      '',
      ...options.screen.options.map(
        (row, index) => `  ${index + 1 === pane.cursor ? '❯' : ' '} ${row.number}. ${row.label}`,
      ),
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');
  const form = {
    capture: async () => ({
      ok: true,
      value: pane.gone ? { visible: '\n  ❯ \n', blocking: false } : { visible: visible(), blocking: 'dialog' },
    }),
    key: async (key: string) => {
      pane.pressed.push(key);
      if (key === 'Down') pane.cursor = Math.min(options.screen.options.length, pane.cursor + 1);
      if (key === 'Up') pane.cursor = Math.max(1, pane.cursor - 1);
      if (key === 'Enter' || key === 'Escape') {
        pane.gone = true;
        ferrets.setPrompt(ferretId('f1'), {});
      }
      return { ok: true, value: undefined };
    },
  };
  Object.assign(ferrets, {
    harness: async () => ({
      form,
      observe: async () => ({ ok: true, value: { typing: options.person === 'typing' } }),
    }),
  });

  const view = {
    id: '0123456789ab',
    sessionId: 'f1',
    title: 'shell',
    state: 'running' as const,
    cols: 80,
    rows: 24,
    viewers: 1,
    createdAt: '2026-12-19T17:00:00.000Z' as never,
    lastActivityAt: '2026-12-19T17:00:00.000Z' as never,
  };
  const terminals = fakeTerminals(options.person === 'viewing' ? [view] : [], {});
  const { asks } = wardenAsks();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation: fakeConversation(),
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => terminals,
    dialogRules: () => [{ harness: 'claude', provided: { rules: CLAUDE_DIALOG_RULES } }],
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  const disarm = subsystem.arm();
  return {
    pane,
    /** Lets `looks` dialog looks pass, each one settled before the next. */
    look: async (looks = 1): Promise<void> => {
      for (let at = 0; at < looks; at += 1) {
        await fake.clock.advance(DIALOG_TICK);
        for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    notices: async (): Promise<readonly string[]> =>
      (
        await Promise.all(
          (await findAll(asks, { state: ['open'] })).map(async ask => String((await asks.show(ask.id))?.raiseKey)),
        )
      ).filter(key => key.includes('warden-dialog')),
    stop: () => (disarm as undefined | (() => void))?.(),
  };
}

describe('an interactive ferret, through the real Warden', () => {
  it('should answer a listed screen while the ferret sits idle, and tell nobody', async () => {
    // Arrange
    const w = world({ mode: 'interactive', screen: SETTINGS });

    // Act
    await w.look(3);

    // Assert: the cursor starts on row 1, the rule's row is 3
    should(w.pane.pressed).eql(['Down', 'Down', 'Enter']);
    should(await w.notices()).eql([]);
    w.stop();
  });

  it('should press nothing on a menu with options, and tell the owner exactly once however long it stands', async () => {
    // Arrange
    const w = world({ mode: 'interactive', screen: PLAN });

    // Act
    await w.look(6);

    // Assert
    should(w.pane.pressed).eql([]);
    should(await w.notices()).eql([`f.f1.warden-dialog:${PLAN.id}`]);
    w.stop();
  });

  for (const person of ['viewing', 'typing'] as const)
    it(`should type nothing, ever, and say nothing while a person is ${person}`, async () => {
      // Arrange
      const w = world({ mode: 'interactive', screen: SETTINGS, person });

      // Act
      await w.look(6);

      // Assert
      should(w.pane.pressed).eql([]);
      should(await w.notices()).eql([]);
      w.stop();
    });

  it('should answer the same screen in an autonomous ferret as before, held or not', async () => {
    // Arrange
    const w = world({ mode: 'auto', screen: SETTINGS, person: 'viewing' });

    // Act
    await w.look(3);

    // Assert
    should(w.pane.pressed).eql(['Down', 'Down', 'Enter']);
    should(await w.notices()).eql([]);
    w.stop();
  });
});
