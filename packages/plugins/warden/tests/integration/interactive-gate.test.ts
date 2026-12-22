import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import type { PaneWatchers } from '@ferretry/plugin-terminals/contract';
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
  /**
   * Who is at the ferret: a SIDE terminal open on a shell it opened, a person's keys in its pane, the app's Console open on
   * its own pane (no key pressed), a raw `tmux attach` client, or the own-pane read failing (an unreadable answer, or a throw).
   */
  readonly person?: 'side-terminal' | 'typing' | 'console' | 'tmux-client' | 'unreadable' | 'throws';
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
    handle: async () => '%1',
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
  // What Terminals says of the ferret's OWN pane: the Console's polling lease plus every person's tmux client.
  const own: Record<string, PaneWatchers> = {};
  if (options.person === 'console' || options.person === 'tmux-client') own.f1 = { kind: 'read', watchers: 1 };
  if (options.person === 'unreadable') own.f1 = { kind: 'unreadable', reason: 'tmux did not answer' };
  const base = fakeTerminals(options.person === 'side-terminal' ? [view] : [], { watchers: own });
  const terminals =
    options.person === 'throws'
      ? {
          ...base,
          paneWatchers: async (): Promise<PaneWatchers> => {
            throw new Error('terminals is gone');
          },
        }
      : base;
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
    /** Who is looking at the ferret's own pane now (the Console closes, a client detaches). */
    own,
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
    /** The Activity rows the Warden kept: what the app's Activity list reads. */
    actions: async () => (await subsystem.status()).actions,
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

  it('should write ONE Activity row for a screen it dismissed on its own, however long the look goes on', async () => {
    // Arrange
    const w = world({ mode: 'auto', screen: SETTINGS });

    // Act
    await w.look(4);
    const rows = (await w.actions()).filter(row => row.action === 'dismiss_dialog');

    // Assert: one row, by the rules (no model), naming the rule and never the pane
    should(w.pane.pressed).eql(['Down', 'Down', 'Enter']);
    should(rows).have.length(1);
    should(rows[0]?.outcome).equal('done');
    should(rows[0]?.by).equal('warden');
    should(rows[0]?.detail).equal('Dismissed a claude settings-error screen (rule claude-settings-error).');
    w.stop();
  });

  it('should write no Activity row while a person holds the screen', async () => {
    // Arrange
    const w = world({ mode: 'interactive', screen: SETTINGS, person: 'console' });

    // Act
    await w.look(4);

    // Assert
    should(await w.actions()).eql([]);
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

  for (const [person, what] of [
    ['side-terminal', 'has a side terminal of the ferret open'],
    ['typing', 'is typing in the ferret’s pane'],
    ['console', 'has the ferret’s own Console open and is only reading (no key)'],
    ['tmux-client', 'has a raw tmux client attached to the ferret’s session'],
    ['unreadable', 'might have the ferret’s own pane open (the read answered it could not tell)'],
    ['throws', 'might have the ferret’s own pane open (the read threw)'],
  ] as const)
    it(`should type nothing, ever, and say nothing while a person ${what}`, async () => {
      // Arrange
      const w = world({ mode: 'interactive', screen: SETTINGS, person });

      // Act
      await w.look(6);

      // Assert
      should(w.pane.pressed).eql([]);
      should(await w.notices()).eql([]);
      w.stop();
    });

  it('should answer the screen the look after the person leaves the Console, and not before', async () => {
    // Arrange
    const w = world({ mode: 'interactive', screen: SETTINGS, person: 'console' });

    // Act
    await w.look(3);
    const whileOpen = [...w.pane.pressed];
    w.own.f1 = { kind: 'read', watchers: 0 };
    await w.look(3);

    // Assert
    should(whileOpen).eql([]);
    should(w.pane.pressed).eql(['Down', 'Down', 'Enter']);
    should(await w.notices()).eql([]);
    w.stop();
  });

  it('should leave an autonomous ferret untouched while the person holds its Console', async () => {
    // Arrange
    const w = world({ mode: 'auto', screen: SETTINGS, person: 'console' });

    // Act
    await w.look(3);

    // Assert
    should(w.pane.pressed).eql([]);
    should(await w.notices()).eql([]);
    w.stop();
  });
});
