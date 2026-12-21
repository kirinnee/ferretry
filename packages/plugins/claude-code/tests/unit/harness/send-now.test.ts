import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SEND_NOW_CHORDS } from '@ferretry/core-ferrets/contract';
import { identityPart } from '../../../daemon/harness/parts/identity.ts';
import { homeText } from '../../../daemon/lib/harness/launch.ts';
import { SEND_NOW_CHORD, SEND_NOW_KEYBINDINGS } from '../../../daemon/lib/harness/send-now.ts';

/**
 * MEASURED on Claude Code 2.1.337 (private tmux, private home, a fake model endpoint): `C-x C-s` is `chat:sendNow` — it cuts
 * the running turn and submits what the composer holds, as ONE new request; three of them 0.3 s apart cut the turn three
 * times; a bare `C-s` is `chat:stash` ("draft stashed"); and a `keybindings.json` in `CLAUDE_CONFIG_DIR` is honoured (a
 * `null` on the chord left the text unsent). The two fixtures are what was written and what the pane drew.
 */
const fixture = (name: string): string => readFileSync(join(import.meta.dir, '../../fixtures/send-now', name), 'utf8');

describe('the Claude send-now chord', () => {
  test('is C-x C-s: a pair, and one a harness may name — never a lone C-s, which stashes the draft', () => {
    expect(SEND_NOW_CHORD).toEqual(['C-x', 'C-s']);
    expect(SEND_NOW_CHORDS).toContainEqual([...SEND_NOW_CHORD]);
    expect(SEND_NOW_CHORD.length).toBe(2);
  });

  test('is declared by the harness as an optional fact beside its stop key', () => {
    const identity = identityPart({} as never);
    expect(identity.sendNow).toEqual(['C-x', 'C-s']);
    expect(identity.turnStop).toEqual({ key: 'Escape', safeWhenIdle: true });
  });

  test('is pinned in the ferret’s own keybindings.json, byte for byte what 2.1.337 was measured to honour', () => {
    expect(SEND_NOW_KEYBINDINGS).toBe(fixture('claude-2.1.337-keybindings.json'));
    expect(JSON.parse(SEND_NOW_KEYBINDINGS)).toEqual({
      bindings: [{ context: 'Chat', bindings: { 'ctrl+x ctrl+s': 'chat:sendNow' } }],
    });
  });

  test('is written with the launch’s other documents, so a person’s bindings in that home cannot change it', () => {
    const text = homeText({
      folder: '/work',
      permissionMode: 'auto',
      instructions: [],
      parts: [],
      settings: new Map(),
      hooks: new Map(),
    });
    expect(text.keybindings).toBe(SEND_NOW_KEYBINDINGS);
  });

  test('the pane after the chord is the fixture: the turn was cut, the new message submitted, the box empty', () => {
    const screen = fixture('claude-2.1.337-after-chord.txt');
    expect(screen).toContain('❯ first task');
    expect(screen).toContain('❯ SECOND message');
    expect(screen.indexOf('first task')).toBeLessThan(screen.indexOf('SECOND message'));
    expect(screen).toContain('esc to interrupt');
  });
});
