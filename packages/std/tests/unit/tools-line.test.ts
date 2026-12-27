import { describe, expect, test } from 'bun:test';
import { toolsLine, toolsLineWords } from '../../src/tools-line.ts';

const row = (id: string, state: string) => ({ id, state, label: id, use: 'x', need: 'required' });
const view = (...rows: [string, string][]) => ({
  platform: 'linux',
  manager: 'apt',
  tools: rows.map(([id, state]) => row(id, state)),
});

describe('what the first page says about the tools', () => {
  test('tmux missing alone: the one sentence, and where it is put right', () => {
    expect(toolsLine(view(['tmux', 'missing'], ['git', 'present'], ['chrome', 'present']))).toEqual({
      title: 'No ferret can start yet: tmux is missing.',
      why: 'Settings, Computer tools installs it, or shows the line to run.',
    });
  });

  test('git and Google Chrome are named only beside a missing tmux', () => {
    expect(toolsLine(view(['tmux', 'missing'], ['git', 'missing']))?.why).toBe(
      'git is missing too. Settings, Computer tools installs them, or shows the lines to run.',
    );
    expect(toolsLine(view(['tmux', 'missing'], ['chrome', 'missing']))?.why).toContain('Google Chrome is missing too.');
    expect(toolsLine(view(['tmux', 'missing'], ['git', 'missing'], ['chrome', 'missing']))?.why).toContain(
      'git and Google Chrome are missing too.',
    );
  });

  test('no line when tmux is there, however much else is missing: Chrome alone has its own question', () => {
    expect(toolsLine(view(['tmux', 'present'], ['git', 'missing'], ['chrome', 'missing']))).toBeUndefined();
  });

  test('no line for a tmux the computer could not judge, and none for an answer that cannot be read', () => {
    expect(toolsLine(view(['tmux', 'unknown']))).toBeUndefined();
    expect(toolsLine(view())).toBeUndefined();
    for (const odd of [undefined, null, 'x', 7, {}, { tools: 'no' }, { tools: [{ id: 3 }] }])
      expect(toolsLine(odd)).toBeUndefined();
  });

  test('an answer with more fields than this knows still reads (only id and state are used)', () => {
    expect(toolsLine({ ...view(['tmux', 'missing']), brandNew: { yes: true } })?.title).toContain('tmux is missing');
  });

  test('the hand lines of the missing tools are joined, tmux first, and the terminal gets them under the sentence', () => {
    const line = toolsLine({
      tools: [
        { id: 'git', state: 'missing', hand: 'sudo apt-get install -y git' },
        { id: 'tmux', state: 'missing', hand: 'sudo apt-get install -y tmux' },
        { id: 'chrome', state: 'present', hand: 'never' },
      ],
    });
    expect(line?.hand).toBe('sudo apt-get install -y tmux ; sudo apt-get install -y git');
    expect(toolsLineWords(line)).toEqual([
      'tools    No ferret can start yet: tmux is missing. git is missing too. Settings, Computer tools installs them, or shows the lines to run.',
      '         Or in a terminal: sudo apt-get install -y tmux ; sudo apt-get install -y git',
    ]);
    expect(toolsLineWords(undefined)).toEqual([]);
  });
});
