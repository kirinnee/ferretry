/**
 * THE SANKEY BESIDE THE TRUTH. Random packs are made from stretches whose true time is known, poured the way the daemon pours them
 * (`breakdownRows`: only the largest names are kept, the rest become "Other names"), and drawn. What the picture says is then held
 * against what was true before the pouring: a node is never too low without "at least", "Only X" is never said when others ran it too,
 * and a named program is truly the largest.
 */
import { describe, expect, it } from 'bun:test';
import type { TimeBreakdownRow, TimeKind } from '../../../contract/index.ts';
import { startFilters } from '../../../app/features/time/flame-model.ts';
import { buildSankey, linkSentence, nodeSentence, type SankeyInput } from '../../../app/features/time/sankey-model.ts';
import { addStretch, type Breakdown, breakdownRows } from '../../../daemon/lib/time/breakdown.ts';

const TYPE: Readonly<Record<string, string>> = {
  test: 'Tests',
  typecheck: 'Type check',
  lint: 'Lint',
  build: 'Build',
  install: 'Install',
};

interface Truth {
  readonly kind: TimeKind;
  readonly ms: number;
  readonly ferret: number;
  readonly command?: string;
  readonly tool?: string;
  readonly target?: string;
}

describe('the sankey beside the truth', () => {
  it('says "at least" where a node is too low, never "Only X" wrongly, and names a program only when it is the largest', () => {
    let seed = 99;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const pick = <T>(items: readonly T[]): T => items[random(items.length)] as T;
    const kinds: readonly TimeKind[] = ['model', 'build', 'build', 'command', 'command', 'ci'];
    const problems: string[] = [];
    let nodes = 0;
    for (let round = 0; round < 250; round += 1) {
      const count = pick([1, 2, 3, 6]);
      const keep = pick([4, 8, 16, 32]);
      const programs = pick([3, 8, 25]);
      const truth: Truth[] = [];
      const inputs: SankeyInput[] = Array.from({ length: count }, (_, ferret) => {
        const map: Breakdown = new Map();
        let at = 0;
        for (let step = 0; step < pick([5, 20, 60]); step += 1) {
          const kind = pick(kinds);
          const ms = 1_000 + Math.floor(Math.exp((random(1000) / 1000) * 14));
          const target = pick([
            'bun',
            'tsc',
            'gh',
            'biome',
            ...Array.from({ length: programs }, (_, n) => `prog${String(n)}`),
          ]);
          const waiting = kind === 'ci' ? true : random(4) === 0;
          const stretch =
            kind === 'model'
              ? { kind }
              : kind === 'build'
                ? { kind, command: pick(['test', 'typecheck', 'lint', 'build']), tool: 'Bash', target }
                : kind === 'ci'
                  ? { kind, command: 'ci', tool: 'Bash', target }
                  : random(3) > 0
                    ? { kind, tool: 'Bash', target }
                    : { kind, tool: pick(['Read', 'Edit', 'Write']), target: `f${String(random(60))}.ts` };
          addStretch(map, { ...stretch, waiting, from: at, to: at + ms } as never, false);
          at += ms;
          truth.push({ ...stretch, ms, ferret } as Truth);
        }
        const rows: TimeBreakdownRow[] = breakdownRows(map, keep);
        return { ferret: count === 1 ? undefined : `f${String(ferret)}`, name: `name${String(ferret)}`, rows };
      });
      const graph = buildSankey(inputs, { kinds: new Set(), commands: new Set() });
      const typeOf = (row: Truth): string | undefined =>
        row.command !== undefined && row.command !== 'ci'
          ? TYPE[row.command]
          : row.tool === 'Bash' && row.command === undefined
            ? 'Commands'
            : undefined;
      const programOf = (row: Truth): string | undefined => (row.tool === 'Bash' ? row.target : undefined);
      const isTool = (row: Truth): boolean => row.tool !== undefined && row.tool !== 'Bash';
      for (const node of graph.columns.flat()) {
        if (node.through === true || node.more !== undefined) continue;
        nodes += 1;
        const text = nodeSentence(graph, node);
        const under = truth.filter(row =>
          node.column === 0
            ? `f:f${String(row.ferret)}` === node.id || (count === 1 && node.id === 'f:self')
            : row.kind === node.kind &&
              (node.column === 1 ||
                (node.column === 2
                  ? typeOf(row) === node.name
                  : (isTool(row) ? row.tool : programOf(row)) === node.name)),
        );
        const real = under.reduce((sum, row) => sum + row.ms, 0);
        if (node.name !== 'Other names') {
          if (real > node.ms && node.floor !== true) problems.push(`too low without "at least": ${text}`);
          const only = /\bOnly (name\d+)\./.exec(text)?.[1];
          if (only !== undefined && new Set(under.map(row => row.ferret)).size > 1)
            problems.push(`untrue "Only": ${text}`);
        }
        const named = /(Most used program: |All of it ran )(.*?)\.(?: |$)/.exec(text);
        if (named !== null && node.column < 3) {
          const sums = new Map<string, number>();
          for (const row of under) {
            const program = programOf(row);
            if (program !== undefined) sums.set(program, (sums.get(program) ?? 0) + row.ms);
          }
          const top = Math.max(0, ...sums.values());
          if (sums.get(named[2] as string) !== top) problems.push(`wrong program: ${text}`);
          if ((named[1] as string).startsWith('All') && under.some(row => programOf(row) !== named[2]))
            problems.push(`"All of it" but not: ${text}`);
        }
      }
      for (const link of graph.links)
        if (/^ to|to :/.test(linkSentence(graph, link))) problems.push('a flow with no name');
    }
    expect(nodes).toBeGreaterThan(1_000);
    expect(problems.slice(0, 5)).toEqual([]);
  });
});
