import { describe, expect, it } from 'bun:test';
import { AWAY_WORDS, CALL_WORDS, type CallWord } from '../../../../contract/call-meter.ts';
import { parseStat, wordOf } from '../../../../daemon/lib/call-meter/proc.ts';
import { type Leader, type Look, type P, track } from '../../../../daemon/lib/call-meter/rule.ts';
import { LIMITS, treeOf } from '../../../../daemon/lib/call-meter/tree.ts';

/** The agent is pid 1 (the root); the command's leader is pid 10 (a session leader below it); every other process shares the leader's session. */
const proc = (pid: number, ppid: number, word: CallWord, over: Partial<P> = {}): P => ({
  pid,
  start: pid,
  startMs: 0,
  ppid,
  sid: 10,
  cpu: 0,
  kids: 0,
  pages: 0,
  word,
  ...over,
});
const look = (at: number, ...procs: P[]): Look => ({ at, procs: [proc(1, 0, 'claude', { sid: 1 }), ...procs] });
const stacksOf = (l: Leader): Record<string, number> =>
  Object.fromEntries([...l.stacks].filter(([, s]) => s.ticks > 0).map(([k, s]) => [k, s.ticks]));

const run = (...looks: Look[]): Leader => {
  const leaders = new Map<string, Leader>();
  for (const l of looks) track(leaders, l, 1);
  return [...leaders.values()][0] as Leader;
};

describe('the program word of a process', () => {
  it('is a word of the closed list, else `other`, and never the name', () => {
    expect(wordOf('direnv')).toBe('direnv');
    expect(wordOf('.direnv-wrapped')).toBe('direnv');
    expect(wordOf('MainThread')).toBe('node');
    for (const front of ['nix-build', 'nix-shell', 'nix-store']) expect(wordOf(front)).toBe('nix'); // so a real build is marked `away`
    expect(wordOf('python3')).toBe('python');
    expect(wordOf('next-server (v1')).toBe('next');
    expect(wordOf('my-secret-tool')).toBe('other');
    expect(wordOf('other')).toBe('other');
    expect(wordOf('short')).toBe('other'); // a program cannot call itself the meter's own word
    expect(wordOf('constructor')).toBe('other');
    expect(wordOf('__proto__')).toBe('other');
    expect(wordOf('')).toBe('other');
    for (const w of AWAY_WORDS) expect(CALL_WORDS).toContain(w);
  });
  it('reads a name with spaces and brackets from the first ( to the last ), and takes the numbers after the last )', () => {
    const f = ['S', 3, 4, 5, ...Array(7).fill(0), 7, 8, 9, 10, ...Array(4).fill(0), 99];
    expect(parseStat(`7 (bash) ${f.join(' ')}`)?.word).toBe('bash');
    expect(parseStat(`7 (a) (b) bun) ${f.join(' ')}`)).toMatchObject({ word: 'other', start: 99 });
    expect(parseStat(`7 (tricky) S 1 (nix) ${f.join(' ')}`)?.word).toBe('other'); // everything up to the LAST ) is the name
    expect(parseStat(`7 )bun( ${f.join(' ')}`)).toBeUndefined(); // no pair in the right order: refused
    expect(Object.keys(parseStat(`7 (bash) ${f.join(' ')}`) ?? {})).toEqual([
      'ppid',
      'sid',
      'cpu',
      'kids',
      'start',
      'word',
    ]); // no field holds the name
  });
});

describe('the tree of one command, by stack of program words', () => {
  it('puts CPU on the stack from the leader down, equal neighbours joined, by each process’s own increase', () => {
    const l = run(
      look(
        1_000,
        proc(10, 1, 'direnv', { cpu: 2, pages: 10 }),
        proc(11, 10, 'bash', { cpu: 5, pages: 20 }),
        proc(12, 11, 'bash', { cpu: 3, pages: 5 }), // a subshell: joined with the bash above it
        proc(13, 12, 'bun', { cpu: 40, pages: 300 }),
      ),
      look(
        3_000,
        proc(10, 1, 'direnv', { cpu: 2, pages: 10 }),
        proc(11, 10, 'bash', { cpu: 6, pages: 20 }),
        proc(12, 11, 'bash', { cpu: 3, pages: 5 }),
        proc(13, 12, 'bun', { cpu: 90, pages: 280 }),
      ),
    );
    expect(stacksOf(l)).toEqual({ direnv: 2, 'direnv>bash': 9, 'direnv>bash>bun': 90 });
    expect(l.stacks.get('direnv>bash>bun')).toMatchObject({ aliveMs: 2_000, selfMs: 2_000, pages: 300 }); // nothing under it: all of it its own
    expect(l.stacks.get('direnv>bash')).toMatchObject({ aliveMs: 2_000, selfMs: 0 }); // always waiting for what it started
    expect(l.stacks.get('direnv')?.selfMs).toBe(0);
    expect(l.attributed).toBe(101);
    expect(l.ticks).toBeGreaterThanOrEqual(l.attributed);
  });

  it('leaves the increase of a process that ran another program in "not told apart", so no number leans to nix or to what follows it', () => {
    const l = run(
      look(1_000, proc(10, 1, 'nix', { cpu: 10 })),
      look(2_000, proc(10, 1, 'bun', { cpu: 30 })), // the same process (same pid and start): nix became bun, and 20 could be either's
      look(3_000, proc(10, 1, 'bun', { cpu: 35 })), // the word is the same as at the look before: this 5 is bun's
    );
    expect(stacksOf(l)).toEqual({ nix: 10, bun: 5 });
    expect(l.attributed).toBe(15);
    expect(l.ticks).toBe(35); // the command's number holds all of it
    expect(l.away).toBe(true);
    expect(l.stacks.get('bun')?.aliveMs).toBe(1_000); // the look that saw nix become bun gives time to neither
    expect(l.stacks.get('nix')?.aliveMs).toBe(0);
  });

  it('leaves the short children of a process that ran another program in "not told apart" too', () => {
    const l = run(
      look(1_000, proc(10, 1, 'nix', { cpu: 10 })),
      look(2_000, proc(10, 1, 'bun', { cpu: 12, kids: 50 })), // nix's own git children ended (50) and it became bun: whose are they?
      look(3_000, proc(10, 1, 'bun', { cpu: 13, kids: 70 })), // the same word again: 20 of short children are bun's
    );
    expect(stacksOf(l)).toEqual({ nix: 10, bun: 1, 'bun>short': 20 });
    expect(l.ticks).toBe(83);
  });

  it('counts a child that ended once: what was seen is subtracted from its parent’s rise; the rest (too short to be seen, and the last stretch of the child) is `short`', () => {
    const l = run(
      look(1_000, proc(10, 1, 'bash', { cpu: 5 }), proc(11, 10, 'bun', { cpu: 40 })),
      // the child ended after the look: its 47 ticks (40 seen + 7 since) moved into the parent's cutime
      look(2_000, proc(10, 1, 'bash', { cpu: 5, kids: 47 })),
    );
    expect(stacksOf(l)).toEqual({ bash: 5, 'bash>bun': 40, 'bash>short': 7 });
    expect(l.attributed).toBe(52);
    expect(l.ticks).toBe(52); // the stacks are inside the command's number
  });

  it('says `short` for children that were never seen, and nothing when a child was killed and nobody waited for it', () => {
    const never = run(
      look(1_000, proc(10, 1, 'bash', { cpu: 1 })),
      look(2_000, proc(10, 1, 'bash', { cpu: 1, kids: 30 })),
    );
    expect(stacksOf(never)).toEqual({ bash: 1, 'bash>short': 30 });
    const killed = run(
      look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'bun', { cpu: 40 })),
      look(2_000, proc(10, 1, 'bash')), // gone, never waited for: the parent's cutime did not move
    );
    expect(stacksOf(killed)).toEqual({ 'bash>bun': 40 });
    expect(killed.ticks).toBe(40); // what was seen stays: it was used
  });

  it('counts a child and what runs under it once when both end between two looks (all of it moves up in one rise)', () => {
    const l = run(
      look(1_000, proc(10, 1, 'bash', { cpu: 1 }), proc(11, 10, 'bun', { cpu: 2 }), proc(12, 11, 'git', { cpu: 5 })),
      // 11 ended with 3 of its own and 12 with 8: all 11 moved into the leader's cutime at once
      look(2_000, proc(10, 1, 'bash', { cpu: 1, kids: 11 })),
    );
    expect(stacksOf(l)).toEqual({ bash: 1, 'bash>bun': 2, 'bash>bun>git': 5, 'bash>short': 4 });
    expect(l.attributed).toBe(12); // 1 + 3 + 8 were used
  });

  it('does not count twice when a grandchild ended between its parent’s read and its own, and the parent ended before the next look', () => {
    const l = run(
      look(1_000, proc(10, 1, 'task'), proc(11, 10, 'bash'), proc(12, 11, 'bun', { cpu: 4_000 })),
      // bun ended after bash's line was read: bash shows the old numbers, and bun's line is not there
      look(2_000, proc(10, 1, 'task'), proc(11, 10, 'bash')),
      // bash has ended too: all of bun's 4,000 moved up through it into the leader's cutime
      look(3_000, proc(10, 1, 'task', { kids: 4_000 })),
    );
    expect(stacksOf(l)).toEqual({ 'task>bash>bun': 4_000 });
    expect(l.attributed).toBe(4_000);
    expect(l.ticks).toBe(4_000);
  });

  it('does not add the time of a look twice for two processes of one stack when a look missed one of them', () => {
    const l = run(
      look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'bun'), proc(12, 10, 'bun')),
      look(3_000, proc(10, 1, 'bash'), proc(11, 10, 'bun')), // the other one was not read
      look(5_000, proc(10, 1, 'bash'), proc(11, 10, 'bun'), proc(12, 10, 'bun')),
    );
    expect(l.stacks.get('bash>bun')?.aliveMs).toBe(4_000); // from 1 s to 5 s, never 6 s
  });

  it('does not count twice when the child was missed by a look and the parent’s rise comes a look later', () => {
    const l = run(
      look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'bun', { cpu: 40 })),
      look(2_000, proc(10, 1, 'bash')), // the child was reaped between two reads: its parent's number is still old
      look(3_000, proc(10, 1, 'bash', { kids: 40 })),
    );
    expect(stacksOf(l)).toEqual({ 'bash>bun': 40 });
  });

  it('takes no word and no memory from a process younger than 100 ms, and `other` for a young leader', () => {
    const l = run(
      look(
        1_000,
        proc(10, 1, 'bash', { cpu: 1, pages: 50, startMs: 0 }),
        proc(11, 10, 'git', { cpu: 1, pages: 9_999, startMs: 950 }), // 50 ms old: still shows its parent's name
      ),
    );
    expect(stacksOf(l)).toEqual({ bash: 2 });
    expect(l.stacks.get('bash')?.pages).toBe(50);
    const young = run(look(1_000, proc(10, 1, 'bun', { cpu: 1, pages: 9, startMs: 980 })));
    expect(stacksOf(young)).toEqual({ other: 1 });
    expect(young.stacks.get('other')?.pages).toBe(0);
  });

  it('credits time only to a process seen at two looks, once for parallel ones, and never for one seen once', () => {
    const l = run(
      look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'bun'), proc(12, 10, 'bun'), proc(13, 10, 'git')),
      look(3_000, proc(10, 1, 'bash'), proc(11, 10, 'bun'), proc(12, 10, 'bun'), proc(14, 10, 'git')), // another git
    );
    expect(l.stacks.get('bash')?.aliveMs).toBe(2_000);
    expect(l.stacks.get('bash>bun')?.aliveMs).toBe(2_000); // two at once: the stretch once, not twice
    expect(l.stacks.get('bash>git')?.aliveMs).toBe(0); // a different process each look: never joined into one
  });

  it('counts a stretch as a program’s own only with no child at either look and none that ended in between', () => {
    const own = (...looks: Look[]) => run(...looks).stacks.get('bash')?.selfMs;
    const leaf = (at: number, over: Partial<P> = {}) => look(at, proc(10, 1, 'bash', over));
    expect(own(leaf(1_000), leaf(3_000))).toBe(2_000);
    expect(own(leaf(1_000), look(3_000, proc(10, 1, 'bash'), proc(11, 10, 'git')))).toBe(0); // a child at the end
    expect(own(look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'git')), leaf(3_000))).toBe(0); // a child at the start
    expect(own(leaf(1_000), leaf(3_000, { kids: 5 }))).toBe(0); // one ended in between (its ticks moved up)
    expect(own(leaf(1_000))).toBe(0); // seen once
  });

  it('keeps no more than 64 stacks and 8 words while it runs, and adds the rest to `other`', () => {
    const words = CALL_WORDS.filter(w => w !== 'short');
    const wide = Array.from({ length: 70 }, (_, i) =>
      proc(20 + i, 10, words[2 + (i % 20)] as CallWord, { cpu: 1, sid: 10 }),
    );
    // every distinct (word, word) pair is a stack: chains of two give far more than 64
    const chains = wide.map((w, i) => proc(100 + i, w.pid, words[2 + ((i * 7) % 31)] as CallWord, { cpu: 1 }));
    const l = run(look(1_000, proc(10, 1, 'bash'), ...wide, ...chains));
    expect(l.stacks.size).toBeLessThanOrEqual(LIMITS.held);
    expect([...l.stacks.values()].reduce((n, s) => n + s.ticks, 0)).toBe(140);
    const deep = Array.from({ length: 12 }, (_, i) =>
      proc(20 + i, i === 0 ? 10 : 19 + i, (['bash', 'bun', 'git'] as const)[i % 3] as CallWord, { cpu: 1 }),
    );
    const d = run(look(1_000, proc(10, 1, 'nix'), ...deep));
    expect(Math.max(...[...d.stacks.values()].map(s => s.words.length))).toBe(LIMITS.depth);
    expect(stacksOf(d)['nix>bash>bun>git>bash>bun>git>bash']).toBe(6); // the 5 deepest are counted at their ancestor of depth 8, with it
  });

  it('forgets a process that has been gone for a minute, and keeps the book of a leader that is gone, so it is not new when found again', () => {
    const leaders = new Map<string, Leader>();
    track(leaders, look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'bun', { cpu: 5 })), 1);
    track(leaders, look(30_000, proc(10, 1, 'bash')), 1);
    track(leaders, look(100_000, proc(10, 1, 'bash')), 1);
    const rec = leaders.get('10:10') as Leader;
    expect([...(rec.book?.procs.keys() ?? [])]).toEqual(['10:10']);
    track(leaders, look(110_000), 1);
    expect(rec.goneAt).toBe(110_000);
    expect(rec.book).toBeDefined();
    // one look loses the leader and the next finds it: what was counted is not counted again
    const found = new Map<string, Leader>();
    track(found, look(1_000, proc(10, 1, 'bash', { cpu: 7 })), 1);
    track(found, look(2_000), 1);
    track(found, look(3_000, proc(10, 1, 'bash', { cpu: 9 })), 1);
    expect((found.get('10:10') as Leader).attributed).toBe(9);
  });

  it('marks a command that ran a program that may have worked elsewhere', () => {
    expect(run(look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'nix', { cpu: 1 }))).away).toBe(true);
    expect(run(look(1_000, proc(10, 1, 'bash'), proc(11, 10, 'bun', { cpu: 1 }))).away).toBe(false);
  });
});

describe('the stacks of a row', () => {
  const stack = (word: CallWord, ticks: number, aliveMs = 0, pages = 0) => ({
    words: [word] as readonly CallWord[],
    ticks,
    aliveMs,
    selfMs: aliveMs / 2,
    pages,
  });
  it('are largest first, in ms and bytes, with null for memory never seen, and leave out empty ones', () => {
    const m = new Map([
      ['a', stack('bash', 3, 10)],
      ['b', stack('bun', 9, 0, 2)],
      ['c', stack('git', 0, 0)],
    ]);
    expect(treeOf(m)).toEqual([
      { words: ['bun'], cpuMs: 90, seenMs: 0, selfMs: 0, peakBytes: 8_192 },
      { words: ['bash'], cpuMs: 30, seenMs: 10, selfMs: 5, peakBytes: null },
    ]);
  });
  it('rank by the longer of CPU and time alive: a program that waited five minutes is kept beside ones that worked', () => {
    const words = CALL_WORDS.filter(w => w !== 'other' && w !== 'short' && w !== 'nix');
    const m = new Map([
      ...words.slice(0, 24).map((w, i) => [w, stack(w, 100 - i, i)] as const),
      ['nix', stack('nix', 8, 300_000, 1)],
    ]);
    const rows = treeOf(m);
    expect(rows[0]).toMatchObject({ words: ['nix'], cpuMs: 80, seenMs: 300_000 }); // first, though it used 80 ms of processor
    expect(rows).toHaveLength(LIMITS.row);
  });
  it('are at most 20: the largest 19 and `other`, which takes what did not fit and any `other` of its own', () => {
    const words = CALL_WORDS.filter(w => w !== 'other' && w !== 'short');
    const m = new Map([
      ...words.slice(0, 24).map((w, i) => [w, stack(w, 100 - i, i, i)] as const),
      ['other', stack('other', 1, 5, 3)],
    ]);
    const rows = treeOf(m);
    expect(rows).toHaveLength(LIMITS.row);
    const total = [...m.values()].reduce((n, s) => n + s.ticks, 0) * 10;
    expect(rows.reduce((n, r) => n + r.cpuMs, 0)).toBe(total);
    expect(rows.find(r => r.words.join('>') === 'other')).toMatchObject({
      seenMs: 23,
      selfMs: 11.5,
      peakBytes: 23 * 4096,
    }); // the longest seen, the largest single process
    expect(rows.map(r => r.cpuMs)).toEqual([...rows.map(r => r.cpuMs)].sort((a, b) => b - a));
    // an `other` that is itself large sits among the largest and still takes the rest: never two of them
    const big = treeOf(new Map([...m, ['other', stack('other', 95, 5, 3)]]));
    expect(big.length).toBeLessThanOrEqual(LIMITS.row);
    expect(big.filter(r => r.words.join('>') === 'other')).toHaveLength(1);
    expect(big.reduce((n, r) => n + r.cpuMs, 0)).toBe(total + 940);
  });
});
