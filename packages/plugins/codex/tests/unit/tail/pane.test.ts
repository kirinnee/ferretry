import { describe, expect, it } from 'bun:test';
import { AT, pane, translator } from './support.ts';

const look = (text: string) =>
  translator.translate({ input: { source: 'pane', look: text, at: AT }, cursor: undefined });
const turn = (state: string) => [{ register: 'turn', value: { state, since: AT } }];

describe('Codex pane: the two states a rollout cannot tell', () => {
  it('reads an approval on the screen for a command and for file edits, in every recorded Codex version', () => {
    for (const name of [
      'codex-0.145.0-shell.txt',
      'codex-0.145.0-patch.txt',
      'codex-0.156.1-shell.txt',
      'codex-0.156.1-patch.txt',
      'codex-0.164.0-shell.txt',
      'codex-0.164.0-patch.txt',
    ]) {
      const out = look(pane(name));
      expect<unknown>([name, out.registers, out.consumed]).toEqual([name, turn('waiting_approval'), 1]);
      expect<unknown>([out.records, out.proofs, out.gaps]).toEqual([[], [], []]);
    }
  });

  it('reads Codex compacting its context, and keeps the cursor it was given', () => {
    const screen = ['  >_ OpenAI Codex (v0.170.0)', '', '• Compacting (3s • Esc to interrupt)', '', '› '].join('\n');
    const out = translator.translate({ input: { source: 'pane', look: screen, at: AT }, cursor: 'kept' });
    expect<unknown>([out.registers, out.consumed, out.cursor]).toEqual([turn('compacting'), 1, 'kept']);
    expect<unknown>(look(screen.replaceAll('\n', '\r\n')).registers).toEqual(turn('compacting'));
    expect<unknown>(look('• Compacting (1h 2m 3s)\n').registers).toEqual(turn('compacting'));
  });

  it('says nothing of an ordinary screen, so the rollout decides', () => {
    const idle = [
      '  >_ OpenAI Codex (v0.170.0)',
      '',
      '• Hello from the demo.',
      '',
      '› Ask anything',
      '  ? for shortcuts',
    ].join('\n');
    const out = look(idle);
    expect<unknown>([out.registers, out.consumed, out.cursor]).toEqual([[], 0, 'pane']);
  });

  it('is not fooled by a reply that only talks about approvals or compacting', () => {
    const asked = ['• Would you like to run the following command?', '  1. Yes is what I would pick', '', '› '].join(
      '\n',
    );
    const noHint = [
      '  Would you like to run the following command?',
      '',
      '› 1. Yes, proceed (y)',
      '  2. No (esc)',
    ].join('\n');
    const noChoice = [
      '  Would you like to run the following command?',
      '  Press enter to confirm or esc to cancel',
    ].join('\n');
    const hintFirst = [
      '  Press enter to confirm or esc to cancel',
      '› 1. Yes, proceed (y)',
      '  Would you like to run it?',
    ].join('\n');
    const prose = ['• Compacting the notes is next on my list', '• Compacting (sketch)', ''].join('\n');
    for (const screen of [asked, noHint, noChoice, hintFirst, prose, ''])
      expect<unknown>(look(screen).registers).toEqual([]);
  });

  it('reads only the live part of the screen: an old question far up does not count', () => {
    expect<unknown>(look(`${pane('codex-0.164.0-shell.txt')}${'\n'.repeat(60)}› `).registers).toEqual([]);
  });
});
