import { expect, test } from 'bun:test';
import type { HarnessScreenReader } from '@ferretry/core-ferrets/contract';
import { TmuxPaneDelivery } from '../../../terminals/daemon/adapters/tmux/pane-delivery.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../../terminals/daemon/lib/tmux/contracts.ts';
import { harnessController } from '../../../terminals/daemon/lib/tmux/harness-screen.ts';
import { antigravityScreen } from '../../daemon/lib/screen.ts';

const RULE = '─'.repeat(60);
const HINT = 'Describe your next engineering task here...';

/**
 * A tmux server holding agy's DOCUMENTED prompt box (rule, `> composer`, rule, status line), with a composer that takes
 * typed and pasted text and submits it on Enter. It is the real controller + delivery's only counterpart, so what a prompted
 * start does with the pane is what these frames decide.
 */
class AgyPane implements TmuxCommandPort {
  readonly submitted: string[] = [];
  composer = '';
  /** When set, the frame is this instead of the prompt box (a sign-in screen, a permission panel). */
  override: string | undefined;
  private buffer = '';

  private rows(): string[] {
    if (this.override !== undefined) return this.override.split('\n');
    return ['Antigravity CLI', '', RULE, `> ${this.composer === '' ? HINT : this.composer}`, RULE, ' READY'];
  }
  async execute(argv: readonly string[], stdin?: string): Promise<TmuxCommandResult> {
    const ok = (stdout = ''): TmuxCommandResult => ({ code: 0, stdout, stderr: '' });
    switch (argv[0]) {
      case 'has-session':
        return ok();
      case 'display-message':
        return ok(this.override === undefined ? `0||${2 + this.composer.length}|3|24|80\n` : '0||0|0|24|80\n');
      case 'capture-pane': {
        const rows = this.rows();
        if (argv.includes('-S')) {
          const first = Number(argv[argv.indexOf('-S') + 1]);
          const last = Number(argv[argv.indexOf('-E') + 1]);
          return ok(`${rows.slice(first, last + 1).join('\n')}\n`);
        }
        return ok(`${rows.join('\n')}\n`);
      }
      case 'load-buffer':
        this.buffer = stdin ?? '';
        return ok();
      case 'paste-buffer':
        this.composer += this.buffer;
        return ok();
      case 'send-keys': {
        const literal = argv.indexOf('-l');
        if (literal >= 0) this.composer += String(argv[literal + 1]);
        else if (argv.at(-1) === 'Enter' && this.composer !== '') {
          this.submitted.push(this.composer);
          this.composer = '';
        }
        return ok();
      }
      default:
        return ok();
    }
  }
}

const SESSION = 'fy-agy-1';
const delivery = (pane: AgyPane, reader: HarnessScreenReader) =>
  new TmuxPaneDelivery(harnessController(pane, { key: 'antigravity', screenReader: reader }), async () => {}, {
    readinessAttempts: 3,
  });

test('a prompted Antigravity start hands its first task to the real tmux delivery once the documented prompt box is up', async () => {
  const pane = new AgyPane();
  await delivery(pane, antigravityScreen).deliver(SESSION, 'implement the assigned task');
  expect(pane.submitted).toEqual(['implement the assigned task']);
});

test('the same pane with the old every-frame-unreadable reader never became ready, so no first task could be typed', async () => {
  const pane = new AgyPane();
  const blind: HarnessScreenReader = {
    key: 'antigravity',
    read: () => ({ working: true, atPrompt: false, composer: null }),
  };
  await expect(delivery(pane, blind).deliver(SESSION, 'implement the assigned task')).rejects.toThrow();
  expect(pane.submitted).toEqual([]);
});

test('a frame that is not the prompt box (sign-in, a permission question) is never typed into', async () => {
  for (const override of [
    'Sign in to continue\nOpen the link in your browser',
    `Accept this file edit?\n${RULE}\n> x\n${RULE}`,
  ]) {
    const pane = new AgyPane();
    pane.override = override;
    await expect(delivery(pane, antigravityScreen).deliver(SESSION, 'implement the assigned task')).rejects.toThrow();
    expect(pane.submitted).toEqual([]);
    expect(pane.composer).toBe('');
  }
});
