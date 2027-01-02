/**
 * A message that begins with a number (`1. Elm, 2. Pear`) is read as the words it is, and a real menu stays a menu. The first
 * frame is a real Claude's, taken twenty minutes after the message was typed and never sent.
 */
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMenuRow } from '@ferretry/std/claude-box';
import { heldAt, readComposer } from '../../../../daemon/lib/tmux/composer-screen.ts';
import { composerLanding, composerState, type DeliveryFrame } from '../../../../daemon/lib/tmux/delivery.ts';
import { idlePromptShown, paneShowsPermissionPrompt, promptIsReady } from '../../../../daemon/lib/tmux/pane.ts';
import { parsePermissionPrompt } from '../../../../daemon/lib/tmux/permission-prompt.ts';
import { turnLookOf } from '../../../../daemon/lib/tmux/turn-look.ts';

const PLUGINS = join(import.meta.dir, '../../../../..');
const STUCK = readFileSync(
  join(PLUGINS, 'terminals/tests/fixtures/composer/claude-draft-begins-with-a-number.txt'),
  'utf8',
);
const RULE = '─'.repeat(40);

/** Claude at rest under `said`, these lines in its box and the cursor behind the last of them. */
function claude(draft: readonly string[], said = '● Done.', width = 40): DeliveryFrame {
  const rule = '─'.repeat(width);
  const rows = draft.map((line, at) => (at === 0 ? `❯\u00a0${line}` : line === '' ? '' : `  ${line}`));
  const above = [said, '', rule];
  return {
    alive: true,
    dead: false,
    promptReady: false,
    visible: [...above, ...rows, rule, '  ⏵⏵ bypass permissions on (shift+tab to cycle)', ''].join('\n'),
    cursorX: Math.max(2, rows.at(-1)?.length ?? 0),
    cursorY: above.length + rows.length - 1,
  };
}
const LISTS: readonly (readonly string[])[] = [
  ['1. Elm, 2. Pear'],
  ['1) yes'],
  ['2026. was a good year'],
  ['1. Elm', '2. Pear'],
  ['1. Elm', '2. Pear', '', 'and tell me why'],
  ['do you want to know my picks?', '1. Elm', '2. Pear'],
  ['ask her this:', 'do you want to go on?', '1. Yes', '2. No'],
];

describe('a message that begins with a number', () => {
  it('should be read off a real screen as what stands in the box', () => {
    const row = STUCK.split('\n').findIndex(line => line.includes('1. Elm'));
    const cursor = { x: 17, y: row };
    expect(readComposer(STUCK, cursor)).toEqual({ text: '1. Elm, 2. Pear', placeholder: false, pasted: false });
    expect(heldAt(STUCK, cursor, '1. Elm, 2. Pear', false)).toBe('composer');
    expect(idlePromptShown(STUCK)).toBe(true);
  });

  it('should be seen to land, so that it is sent, and be held as a draft until then', () => {
    for (const lines of LISTS) {
      const text = lines.join('\n');
      const frame = claude(lines);
      const { cursorX: x, cursorY: y } = frame;
      expect([text, readComposer(frame.visible, { x, y })?.text]).toEqual([text, text]);
      expect(composerState(frame)).toEqual({ kind: 'input', text });
      expect([text, composerLanding(frame, text, false)]).toEqual([text, 'chars']);
      expect([text, heldAt(frame.visible, { x, y }, text, false)]).toEqual([text, 'composer']);
    }
  });

  it('should be nobody’s question: a list under "do you want to" stands in the box, not in a menu', () => {
    for (const said of ['● Done.', '● Would you like to have elm or pear?'])
      for (const lines of LISTS) {
        const { visible } = claude(lines, said);
        expect([visible, idlePromptShown(visible)]).toEqual([visible, true]);
        expect([paneShowsPermissionPrompt(visible), parsePermissionPrompt(visible)]).toEqual([false, undefined]);
      }
  });

  it('should leave the ferret ready where the cursor stands at the start of the words', () => {
    const { visible, cursorY } = claude(['1. Elm']);
    expect(promptIsReady(visible, cursorY, 2)).toBe(true);
  });

  it('should leave it ready where Claude itself suggests such words, in grey: nobody typed them, and the box is empty', () => {
    // Off a real screen: "❯ 69." passed for a row of a menu, and every message waited at an idle ferret with two shells running.
    const frame = claude(['69.30 is public, please press'], '✻ Worked for 17s · done 8:09 AM · 2 shells still running');
    const { visible, cursorY } = frame;
    expect([promptIsReady(visible, cursorY, 2), idlePromptShown(visible)]).toEqual([true, true]);
    expect(composerState({ ...frame, cursorX: 2, composerInk: 'dim' })).toEqual({ kind: 'empty' });
  });
});

describe('a question with a list in the conversation above the message box', () => {
  const ECHO = readFileSync(
    join(PLUGINS, 'terminals/tests/fixtures/composer/claude-idle-under-the-echo-of-a-list.txt'),
    'utf8',
  );
  /** What may hold a message, off one look at the pane: a permission question, a dialog, a startup prompt, no idle box. */
  const held = (visible: string) => {
    const { permission, request, dialog, prompt, atPrompt } = turnLookOf(
      { alive: true, dead: false, promptReady: false, history: '', visible },
      text => text,
    );
    return { permission, request, dialog, prompt, atPrompt };
  };
  const FREE = { permission: false, request: undefined, dialog: undefined, prompt: undefined, atPrompt: true };

  it('should hold no message: not the echo of a list the person sent, off a real screen', () => {
    expect(ECHO).toContain('Approve this for me');
    expect(held(ECHO)).toEqual(FREE);
  });

  it('should hold none where the ferret asks so, on a wide screen and a narrow one', () => {
    const asks = '● Would you like to have it painted?\n\n  1. Yes, green\n  2. No';
    for (const width of [80, 45])
      for (const draft of ['', 'the first one', '1. and quickly']) {
        const { visible } = claude([draft], asks, width);
        expect([width, draft, held(visible)]).toEqual([width, draft, FREE]);
      }
  });

  it('should be a question again as soon as one part of the proof is missing', () => {
    const asks = ' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel';
    const { visible } = claude([''], asks);
    const rows = visible.split('\n');
    const upper = rows.findIndex(row => row.startsWith('───'));
    const doubts: Readonly<Record<string, string>> = {
      'no box at all': asks,
      'under an older box': `${claude(['elm']).visible}\n${asks}`,
      'the upper rule shorter than the lower': rows.with(upper, '────').join('\n'),
      'the lower rule out of the picture': rows.slice(0, upper + 2).join('\n'),
    };
    for (const [why, frame] of Object.entries(doubts))
      expect([why, paneShowsPermissionPrompt(frame)]).toEqual([why, true]);
  });
});

describe('a real menu', () => {
  const MENU = /^\s*[│|]?\s*[>›❯»]\s*\d+[.)]/u;
  const recorded = readdirSync(PLUGINS).flatMap(plugin => {
    const dir = join(PLUGINS, plugin, 'tests/fixtures');
    let names: string[] = [];
    try {
      names = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.txt'));
    } catch {
      // A plugin with no recorded screens.
    }
    return names
      .filter(name => !/claude-(?:draft-begins-with-a-number|idle-under-the-echo-of-a-list)\.txt$/u.test(name))
      .map(name => ({ name: join(plugin, name), lines: readFileSync(join(dir, name), 'utf8').split('\n') }));
  });

  it('should stay one on every screen ever recorded, the one of 2.1.327 in the first column among them', () => {
    const rows = recorded.flatMap(({ name, lines }) =>
      lines.flatMap((line, at) => (MENU.test(line) ? [{ name, line, menu: isMenuRow(lines, at) }] : [])),
    );
    expect(rows.length).toBeGreaterThan(60);
    expect(rows.some(({ name, line }) => name.includes('claude-2.1.327-question-form') && line === '❯ 1. Red')).toBe(
      true,
    );
    expect(rows.filter(({ menu }) => !menu)).toEqual([]);
  });

  it('should stay a question on every recorded screen that asks one, on wide panes and on 45 columns', () => {
    const choice = /^\s*[│|]?\s*(?:[>›❯»▌]\s*)?[1-9][.)]\s+\S/u;
    const asks = /do you want to|would you like to|allow command|approve this/iu;
    const questions = recorded.filter(({ lines }) => {
      const shown = lines.join('\n').trimEnd().split('\n').slice(-25);
      return shown.filter(line => choice.test(line)).length > 1 && asks.test(shown.join('\n'));
    });
    expect(questions.length).toBeGreaterThan(60);
    expect(questions.filter(({ name }) => /-45(?:col|x\d+)?\.txt$/u.test(name)).length).toBeGreaterThan(5);
    const missed = questions.filter(({ lines }) => !paneShowsPermissionPrompt(lines.join('\n')));
    expect(missed.map(({ name }) => name)).toEqual([]);
  });

  it('should never take a message, though its choices stand under a rule', () => {
    const chat = [
      'Which wood?',
      '',
      '  1. Elm',
      '  2. Pear',
      RULE,
      '❯ 3. Chat about this',
      '',
      'Enter to select · Esc to cancel',
    ];
    const limit = [
      RULE,
      '  What do you want to do?',
      '',
      '  ❯ 1. Wait here, then continue',
      '    2. Stop',
      '',
      '  Enter to confirm · Esc to cancel',
    ];
    const permission = [
      RULE,
      ' Bash command',
      '',
      '   ls',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      '',
      ' Esc to cancel',
    ];
    for (const lines of [chat, limit, permission]) {
      const visible = lines.join('\n');
      expect([visible, idlePromptShown(visible), readComposer(visible, {})]).toEqual([visible, false, undefined]);
    }
    expect(parsePermissionPrompt(permission.join('\n'))?.question).toBe('Do you want to proceed?');
  });
});
