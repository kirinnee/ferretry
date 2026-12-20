import { describe, expect, test } from 'bun:test';
import { type RosterSource, createTailRoster } from '../../../tail/lib/roster.ts';

function rig() {
  const state = {
    live: [] as { ferretId: string; harness: string | undefined }[],
    files: new Map<string, string | undefined>(),
    failing: new Set<string>(),
  };
  const source: RosterSource = {
    live: () => state.live,
    transcript: async ferret => {
      if (state.failing.has(ferret)) throw new Error('stat failed');
      return state.files.get(ferret);
    },
  };
  const roster = createTailRoster(source);
  let changes = 0;
  roster.onChange(() => (changes += 1));
  return { state, roster, changes: () => changes };
}

describe('the roster of tails', () => {
  test('lists a live ferret once its harness proves a file, and says so once; a ferret with no harness or no file yet has none', async () => {
    const { state, roster, changes } = rig();
    state.live = [
      { ferretId: 'oak', harness: 'claude-code' },
      { ferretId: 'elm', harness: undefined },
      { ferretId: 'ash', harness: 'codex' },
    ];
    state.files.set('oak', '/h/oak.jsonl');
    await roster.refresh();
    expect(roster.list()).toEqual([{ ferretId: 'oak', harness: 'claude-code', file: '/h/oak.jsonl' }]);
    await roster.refresh();
    expect(changes()).toBe(1);
    state.files.set('ash', '/h/ash.jsonl');
    await roster.refresh();
    expect(roster.list().map(item => item.ferretId)).toEqual(['oak', 'ash']);
    expect(changes()).toBe(2);
  });

  test('a file that moves, a ferret that stops and a stat that fails are each a change or a quiet skip', async () => {
    const { state, roster, changes } = rig();
    state.live = [{ ferretId: 'oak', harness: 'codex' }];
    state.files.set('oak', '/h/a.jsonl');
    await roster.refresh();
    state.files.set('oak', '/h/b.jsonl');
    await roster.refresh();
    expect(roster.list()[0]?.file).toBe('/h/b.jsonl');
    state.failing.add('oak');
    await roster.refresh();
    expect(roster.list()).toEqual([]);
    expect(changes()).toBe(3);
    state.failing.clear();
    await roster.refresh();
    expect(roster.list()[0]?.file).toBe('/h/b.jsonl');
    state.live = [];
    await roster.refresh();
    expect(roster.list()).toEqual([]);
    expect(changes()).toBe(5);
  });

  test('a listener that throws does not stop the others, and one that cancelled is not told', async () => {
    const { state, roster } = rig();
    const heard: string[] = [];
    roster.onChange(() => {
      throw new Error('listener bug');
    });
    const cancel = roster.onChange(() => heard.push('cancelled'));
    roster.onChange(() => heard.push('kept'));
    cancel();
    state.live = [{ ferretId: 'oak', harness: 'codex' }];
    state.files.set('oak', '/h/a.jsonl');
    await roster.refresh();
    expect(heard).toEqual(['kept']);
  });

  test('a refresh asked for during a pass runs once more after it, so no change is missed', async () => {
    const { state, roster } = rig();
    state.live = [{ ferretId: 'oak', harness: 'codex' }];
    const first = roster.refresh();
    state.files.set('oak', '/h/a.jsonl');
    const second = roster.refresh();
    await Promise.all([first, second]);
    expect(roster.list()).toEqual([{ ferretId: 'oak', harness: 'codex', file: '/h/a.jsonl' }]);
  });
});
