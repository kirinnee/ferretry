/** P3a: Claude's ended-login line is read as the dialog kind `login-ended`, by the turn look only, never as a send-blocker. */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HarnessDialogSchema } from '../../../../daemon/lib/protocol/harness-dialog.ts';
import { paneBlockingDialog, parseHarnessDialog, parseLoginEnded } from '../../../../daemon/lib/tmux/harness-dialog.ts';
import { turnLookOf } from '../../../../daemon/lib/tmux/turn-look.ts';

const LOGIN_ENDED = join(import.meta.dir, '../../../fixtures/login-ended');
const fixture = (name: string): string => readFileSync(join(LOGIN_ENDED, `${name}.txt`), 'utf8');
const RULE = '─'.repeat(40);
const COMPOSER = [
  RULE,
  '❯ ',
  RULE,
  '  👤 dev │ 🤖 Sonnet 5.5 │ 📂 project',
  '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
];
const frameOf = (...above: string[]): string => [...above, ...COMPOSER].join('\n');
const kindOf = (frame: string): string | undefined => parseLoginEnded(frame)?.kind;
const stateOf = (visible: string) => ({ dead: false, alive: true, promptReady: true, history: '', visible });

describe('the turn look carries Claude’s dead-login line as a login-ended dialog (real panes)', () => {
  for (const name of ['claude-login-ended-time-limit', 'claude-login-ended-repeated']) {
    test(`${name}: look.dialog.kind is login-ended, with no option and no selection`, () => {
      const look = turnLookOf(stateOf(fixture(name)), text => text);
      const dialog = look.dialog as { kind?: string; options?: unknown[]; selected?: number } | undefined;
      expect(dialog?.kind).toBe('login-ended');
      expect(dialog?.options).toEqual([]);
      expect(dialog?.selected).toBeUndefined();
      expect(HarnessDialogSchema.safeParse(look.dialog).success).toBe(true);
    });
  }

  test('it does NOT block a send: the modal reader and the blocking line see nothing (the composer is live)', () => {
    for (const name of ['claude-login-ended-time-limit', 'claude-login-ended-repeated']) {
      expect(parseHarnessDialog(fixture(name))).toBeUndefined();
      expect(paneBlockingDialog(fixture(name))).toBeUndefined();
    }
  });
});

describe('the ended-login line is matched exactly', () => {
  test('the seven real Claude Code 2.1.327 constants read, wrapped or not, in any case', () => {
    const wordings = [
      '● Login reached its time limit · Please run /login',
      '● Login expired · Please run /login',
      '● OAuth token revoked · Please run /login',
      '● Not logged in · Please run /login',
      '● Authentication required · Sign in again to continue',
      '● Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile',
      '● Failed to authenticate: this login reached its time limit · Sign in again to continue',
    ];
    expect(wordings.map(line => kindOf(frameOf('', line, '')))).toEqual(wordings.map(() => 'login-ended'));
    expect(kindOf(frameOf('', '● Login reached its time limit · Please run', '  /login', ''))).toBe('login-ended');
    expect(kindOf(frameOf('', '● LOGIN EXPIRED · PLEASE RUN /LOGIN', ''))).toBe('login-ended');
  });

  test('bare forms and near-misses read nothing', () => {
    const bare = [
      '● Login expired',
      '● Login expired.',
      '● OAuth token revoked',
      '● Please run /login',
      '● Login expired · Please run /login.',
    ];
    expect(bare.map(line => kindOf(frameOf('', line, '')))).toEqual(bare.map(() => undefined));
  });

  test('words only QUOTED, a tool result, a prompt echo, a later reply, no composer: nothing', () => {
    const quotes = [
      '● The error said "Login reached its time limit · Please run /login", so I am checking the login.',
      '● "Login reached its time limit · Please run /login"',
    ];
    expect(quotes.map(line => kindOf(frameOf('', line, '')))).toEqual(quotes.map(() => undefined));
    expect(
      kindOf(frameOf('● Bash(cat note.txt)', '  ⎿  Login reached its time limit · Please run /login', '')),
    ).toBeUndefined();
    expect(kindOf(frameOf('❯ Login reached its time limit · Please run /login', ''))).toBeUndefined();
    expect(kindOf(frameOf('● Login expired · Please run /login', '', '● That was the old login.', ''))).toBeUndefined();
    expect(kindOf('● Login reached its time limit · Please run /login')).toBeUndefined();
    expect(kindOf(frameOf('● Done.', ''))).toBeUndefined();
  });

  test('a healthy look carries no dialog', () => {
    expect(turnLookOf(stateOf(frameOf('● Done.', '')), text => text).dialog).toBeUndefined();
  });
});
