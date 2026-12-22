import { describe, expect, it } from 'bun:test';
import { undo } from '@codemirror/commands';
import { history } from '@codemirror/commands';
import { ChangeSet, EditorState } from '@codemirror/state';
import { followSpec } from '../../../../app/features/files/file-follow-editor.ts';
import { diff } from '@codemirror/merge';
import { type FollowMerge, mergeDiskChange } from '../../../../app/features/files/file-follow-merge.ts';

/** A small seeded generator: the same seed is the same file and the same edits, so a failure can be run again. */
const random = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (below: number): number => Math.floor(next() * below),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T,
  };
};

type Kind = 'replace' | 'delete' | 'insert';
interface Group {
  readonly owner: 'mine' | 'theirs';
  readonly kind: Kind;
  /** First line (0-based) the group edits, and how many lines it covers. An insert covers `at` and `at + 1`. */
  readonly at: number;
  readonly count: number;
  readonly words: string;
}

const baseLines = (total: number, rng: ReturnType<typeof random>): string[] =>
  Array.from(
    { length: total },
    (_, at) => `line ${String(at)} ${rng.pick(['alpha', 'beta', 'gamma', 'delta'])} ${String(rng.int(1000))}`,
  );

/** The lines after the groups were applied (groups never overlap, so the order inside one text is the order of the file). */
const apply = (lines: readonly string[], groups: readonly Group[]): string[] => {
  const out: string[] = [];
  let line = 0;
  for (const group of [...groups].sort((a, b) => a.at - b.at)) {
    while (line < group.at) out.push(lines[line++] as string);
    if (group.kind === 'insert') {
      out.push(lines[line++] as string, `new ${group.words}`, `new ${group.words} again`);
    } else {
      for (let n = 0; n < group.count; n++) {
        const original = lines[line++] as string;
        if (group.kind === 'replace') out.push(original.replace(/line/u, `edit ${group.words}`));
      }
    }
  }
  while (line < lines.length) out.push(lines[line++] as string);
  return out;
};

/** Groups on a file of `total` lines, `gap` or more untouched lines between any two. */
const groupsFor = (
  rng: ReturnType<typeof random>,
  total: number,
  gap: number,
  owners: (index: number) => 'mine' | 'theirs',
): Group[] => {
  const groups: Group[] = [];
  let at = rng.int(3);
  for (let index = 0; at + 3 < total; index++) {
    const kind = rng.pick<Kind>(['replace', 'delete', 'insert']);
    const count = kind === 'insert' ? 2 : 1 + rng.int(3);
    if (at + count >= total) break;
    groups.push({ owner: owners(index), kind, at, count, words: `w${String(rng.int(99))}` });
    at += count + gap + rng.int(3);
  }
  return groups;
};

const text = (lines: readonly string[], ending: '\n' | '\r\n', finalBreak: boolean): string =>
  lines.join(ending) + (finalBreak ? ending : '');

const SEEDS = Array.from({ length: 120 }, (_, at) => at + 1);

describe('mergeDiskChange: base, mine, theirs -> the merged text, or "overlap"', () => {
  it('different lines, with a line or more between them: both changes are in the result, whichever way round, and splices make it', () => {
    for (const seed of SEEDS) {
      const rng = random(seed);
      const base = baseLines(20 + rng.int(40), rng);
      const groups = groupsFor(rng, base.length, 1, () => rng.pick(['mine', 'theirs'] as const));
      const ending = rng.pick(['\n', '\r\n'] as const);
      const finalBreak = rng.int(2) === 0;
      const make = (chosen: readonly Group[]): string => text(apply(base, chosen), ending, finalBreak);
      const baseText = make([]);
      const mine = make(groups.filter(group => group.owner === 'mine'));
      const theirs = make(groups.filter(group => group.owner === 'theirs'));
      const everything = make(groups);
      const result = mergeDiskChange(baseText, mine, theirs);
      expect({ seed, ...(result.kind === 'merged' ? { text: result.text } : result) }).toEqual({
        seed,
        text: everything,
      });
      // The order of the two does not matter.
      const other = mergeDiskChange(baseText, theirs, mine);
      expect(other.kind === 'merged' ? other.text : other.kind).toBe(everything);
      // The splices are what an editor holding `mine` applies, in its own LF lines.
      if (result.kind !== 'merged') continue;
      const lf = mine.replaceAll('\r\n', '\n');
      const doc = ChangeSet.of([...result.splices], lf.length).apply(EditorState.create({ doc: lf }).doc);
      expect(doc.toString()).toBe(everything.replaceAll('\r\n', '\n'));
    }
  });

  it('the same lines, or lines next to each other, on both sides is "overlap"', () => {
    for (const seed of SEEDS) {
      const rng = random(seed);
      const base = baseLines(20 + rng.int(20), rng);
      const at = 2 + rng.int(10);
      const kind = (): Kind => rng.pick<Kind>(['replace', 'delete']);
      // The second change is on the same line, or the next one (touching).
      const second = at + rng.int(2);
      const mineGroup: Group = { owner: 'mine', kind: kind(), at, count: 1, words: 'one' };
      const theirGroup: Group = {
        owner: 'theirs',
        kind: kind(),
        at: second === at ? at : at + 1,
        count: 1,
        words: 'two',
      };
      const baseText = text(base, '\n', true);
      const [mine, theirs] = [text(apply(base, [mineGroup]), '\n', true), text(apply(base, [theirGroup]), '\n', true)];
      // Two sides that came to the very same text (both deleted the one line) have nothing to choose between.
      if (mine === theirs) continue;
      expect({ seed, kind: mergeDiskChange(baseText, mine, theirs).kind }).toEqual({ seed, kind: 'overlap' });
    }
  });

  it('a line between two changes is enough to merge them (a deleted line included); none between is overlap', () => {
    const base = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n';
    const deleted3 = 'l1\nl2\nl4\nl5\nl6\nl7\nl8\n';
    expect(mergeDiskChange(base, deleted3, 'l1\nl2\nl3\nl4\nX\nl6\nl7\nl8\n')).toMatchObject({
      kind: 'merged',
      text: 'l1\nl2\nl4\nX\nl6\nl7\nl8\n',
    });
    expect(mergeDiskChange(base, deleted3, 'l1\nl2\nl3\nX\nl5\nl6\nl7\nl8\n').kind).toBe('overlap');
    expect(mergeDiskChange(base, deleted3, 'l1\nX\nl3\nl4\nl5\nl6\nl7\nl8\n').kind).toBe('overlap');
    // Lines added between two lines meet a change of either neighbour, and nothing further off.
    const added = 'l1\nl2\nnew\nl3\nl4\nl5\nl6\nl7\nl8\n';
    expect(mergeDiskChange(base, added, 'l1\nX\nl3\nl4\nl5\nl6\nl7\nl8\n').kind).toBe('overlap');
    expect(mergeDiskChange(base, added, 'l1\nl2\nX\nl4\nl5\nl6\nl7\nl8\n').kind).toBe('overlap');
    expect(mergeDiskChange(base, added, 'l1\nl2\nl3\nX\nl5\nl6\nl7\nl8\n').kind).toBe('merged');
  });

  it('a change on one side only is just that change', () => {
    const base = 'a\nb\nc\n';
    expect(mergeDiskChange(base, base, 'a\nB\nc\n')).toMatchObject({ kind: 'merged', text: 'a\nB\nc\n' });
    expect(mergeDiskChange(base, 'a\nb\nc\nd\n', base)).toMatchObject({
      kind: 'merged',
      text: 'a\nb\nc\nd\n',
      splices: [],
    });
    expect(mergeDiskChange(base, 'x\n', 'x\n')).toMatchObject({ kind: 'merged', text: 'x\n' });
  });

  it('marks the lines the disk changed, and only those', () => {
    const base = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
    const result = mergeDiskChange(
      base,
      'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n',
      'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n',
    ) as Extract<FollowMerge, { kind: 'merged' }>;
    expect(result.text).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n');
    expect(result.lines).toEqual([{ from: 7, to: 7 }]);
  });

  it('a BOM, a missing final newline and CRLF are kept as they were', () => {
    const base = '\u{feff}a\r\nb\r\nc\r\nd\r\ne\r\nf';
    const merged = mergeDiskChange(base, '\u{feff}A\r\nb\r\nc\r\nd\r\ne\r\nf', '\u{feff}a\r\nb\r\nc\r\nd\r\ne\r\nF');
    expect(merged).toMatchObject({ kind: 'merged', text: '\u{feff}A\r\nb\r\nc\r\nd\r\ne\r\nF' });
  });

  it('line endings that differ between the three (or mix) cannot be told apart by line: overlap', () => {
    expect(mergeDiskChange('a\nb\nc\nd\n', 'A\nb\nc\nd\n', 'a\r\nb\r\nc\r\nd\r\n').kind).toBe('overlap');
    expect(mergeDiskChange('a\r\nb\r\n', 'A\r\nb\r\n', 'a\r\nb\nc\r\n').kind).toBe('overlap');
    expect(mergeDiskChange('a\nb\rc\n', 'A\nb\rc\n', 'a\nb\rc\nd\n').kind).toBe('overlap');
  });

  it('undo afterwards takes back only what the person typed, never the change from disk', () => {
    const base = 'a\nb\nc\nd\ne\nf\ng\nh\n';
    const mine = 'a\nb\nc\nd\ne\nf\ng\nH\n';
    const theirs = 'A\nb\nc\nd\ne\nf\ng\nh\n';
    const result = mergeDiskChange(base, mine, theirs);
    if (result.kind !== 'merged') throw new Error('expected a merge');
    let state = EditorState.create({ doc: base, extensions: [history()] });
    // The person's typing, as one history step.
    state = state.update({ changes: { from: base.length - 2, to: base.length - 1, insert: 'H' } }).state;
    expect(state.doc.toString()).toBe(mine);
    state = state.update(followSpec(result.splices, result.lines)).state;
    expect(state.doc.toString()).toBe('A\nb\nc\nd\ne\nf\ng\nH\n');
    undo({ state, dispatch: transaction => (state = transaction.state) });
    expect(state.doc.toString()).toBe(theirs);
  });

  it('a changed line is cut down to the characters that differ: undo gives the old digits back in place, and the cursor stays', () => {
    // The person saved `let b = 50;` (base and mine), typed 50 over 2 earlier in this history; the ferret then adds a comment.
    const original = 'let a = 1;\nlet b = 2;\nlet c = 3;\n';
    const saved = 'let a = 1;\nlet b = 50;\nlet c = 3;\n';
    const theirs = 'let a = 1;\nlet b = 50; // ferret\nlet c = 3;\n';
    const result = mergeDiskChange(saved, saved, theirs);
    if (result.kind !== 'merged') throw new Error('expected a merge');
    let state = EditorState.create({ doc: original, extensions: [history()], selection: { anchor: 19 } });
    state = state.update({ changes: { from: 19, to: 20, insert: '50' }, userEvent: 'input.type' }).state;
    expect(state.doc.toString()).toBe(saved);
    state = state.update({ selection: { anchor: 19 } }).state;
    state = state.update(followSpec(result.splices, result.lines)).state;
    expect(state.doc.toString()).toBe(theirs);
    expect(state.selection.main.head).toBe(19);
    undo({ state, dispatch: transaction => (state = transaction.state) });
    expect(state.doc.toString()).toBe('let a = 1;\nlet b = 2; // ferret\nlet c = 3;\n');
  });

  it('a pure insert or delete among EQUAL lines could be any of them: it counts as touching a change there', () => {
    // Three equal rows: the person deletes row 1, the ferret ticks row 1. Nobody can know that "row 1" is not row 3.
    const rows = '- [ ] item\n- [ ] item\n- [ ] item\n';
    expect(mergeDiskChange(rows, '- [ ] item\n- [ ] item\n', '- [x] item\n- [ ] item\n- [ ] item\n').kind).toBe(
      'overlap',
    );
    // The same for two equal blocks, and for lines put in beside equal blank lines.
    const block = '  - run: a\n    retries: 3\n';
    const steps = `steps:\n${block}${block}end\n`;
    expect(
      mergeDiskChange(steps, `steps:\n${block}end\n`, `steps:\n  - run: a\n    retries: 9\n${block}end\n`).kind,
    ).toBe('overlap');
    expect(mergeDiskChange('x\n\n\n\ny\n', 'x\n\n\ny\n', 'x\nnew\n\n\ny\n').kind).toBe('overlap');
    // Lines that are all different still merge: nothing could be mistaken for anything else.
    expect(mergeDiskChange('a\nb\nc\nd\ne\n', 'a\nc\nd\ne\n', 'a\nb\nc\nd\nE\n').kind).toBe('merged');
  });

  it('a block that was rewritten is never given to the character diff; a small change inside a line is, and only its own few characters', () => {
    const handed: number[] = [];
    const counting: typeof diff = (a, b, config) => {
      handed.push(a.length + b.length);
      return diff(a, b, config);
    };
    const line = (at: number, tag: string): string => `  "key_${String(at)}": "${tag.repeat(60)}${String(at)}",`;
    const file = (tag: string, from: number, to: number): string =>
      `${Array.from({ length: 400 }, (_, at) => line(at, at >= from && at < to ? tag : 'a')).join('\n')}\n`;
    // The ferret rewrites 300 lines of 400; the person typed one character on the first line.
    const base = file('a', 0, 0);
    const theirs = file('b', 50, 350);
    const mine = `x${base}`;
    const big = mergeDiskChange(base, mine, theirs, counting);
    expect(big).toMatchObject({ kind: 'merged', text: `x${theirs}` });
    // Nothing near 300 lines of text reached it (the whole block would be about 40,000 characters on each side).
    expect(Math.max(0, ...handed)).toBeLessThanOrEqual(2000);
    // A line that changed a little: only the few differing characters are handed over, and the splice is that small.
    handed.length = 0;
    const small = mergeDiskChange(base, mine, base.replace('"key_7"', '"key_7" /* f */'), counting);
    if (small.kind !== 'merged') throw new Error('expected a merge');
    expect(handed.length).toBeGreaterThan(0);
    expect(Math.max(...handed)).toBeLessThan(40);
    expect(small.splices.map(splice => splice.insert)).toEqual([' /* f */']);
  });
});
