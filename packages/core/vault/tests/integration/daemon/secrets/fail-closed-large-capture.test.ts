import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';

/**
 * CORE-4b, fail closed: the SYNCHRONOUS `cells` and `lines` of the real Vault take at most 64 KiB of joined text and throw
 * above that. The throw must carry no part of the text it refused, and a capture or file over it that is read through
 * the sliced readers is masked whole. (What each CALLER does with the throw is the terminals test of the same name.)
 */
const KEY = `sk-ant-api03-${'Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx'.repeat(3)}`;
const FRAGMENTS = [KEY, KEY.slice(0, 20), KEY.slice(-20)];
const holdsFragment = (text: string): boolean => FRAGMENTS.some(fragment => text.includes(fragment));

const COLUMNS = 192;
const ROWS = 400; // 76,800 cells: over the 64 KiB (65,536) the synchronous readers accept
const rows = (): string[] =>
  Array.from({ length: ROWS }, (_, row) =>
    (row % 50 === 7 ? `token ${KEY} row ${row}` : `plain output row ${row}`).padEnd(COLUMNS, ' '),
  );

describe('the sync cells and lines of the real Vault fail closed above 64 KiB', () => {
  const logged: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    logged.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
      spies.push(
        spyOn(console, method).mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        }),
      );
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  const redaction = (): VaultRedaction =>
    new VaultRedaction({ matcher: async () => await KeyedMatcher.build(new Map([['ANTHROPIC', KEY]])) });

  const refused = async (work: () => unknown): Promise<string> => {
    let result: unknown;
    let failure: unknown;
    try {
      result = await work();
    } catch (error) {
      failure = error;
    }
    expect(result).toBeUndefined();
    expect(failure).toBeInstanceOf(Error);
    return `${(failure as Error).message}\n${(failure as Error).stack ?? ''}`;
  };

  it('cells over 64 KiB with a planted secret rejects with only a size sentence and returns nothing', async () => {
    const grid = { columns: COLUMNS, rows: rows().map(row => [...row]) };
    const said = await refused(async () => await redaction().read(scope => scope.cells(grid)));
    expect(said).toContain('too large');
    expect(holdsFragment(said)).toBe(false);
    expect(holdsFragment(logged.join('\n'))).toBe(false);
  });

  it('lines over 64 KiB with a planted secret rejects with only a size sentence and returns nothing', async () => {
    const said = await refused(async () => await redaction().read(scope => scope.lines(rows())));
    expect(said).toContain('too large');
    expect(holdsFragment(said)).toBe(false);
    expect(holdsFragment(logged.join('\n'))).toBe(false);
  });

  it('the same text through the sliced cellsAsync and linesAsync is masked whole (the path production takes)', async () => {
    const grid = { columns: COLUMNS, rows: rows().map(row => [...row]) };
    const [cells, lines] = await redaction().read(
      async scope => [await scope.cellsAsync?.(grid), await scope.linesAsync?.(rows())] as const,
    );
    expect(holdsFragment(cells?.rows.map(row => row.join('')).join('\n') ?? KEY)).toBe(false);
    expect(holdsFragment(lines?.join('\n') ?? KEY)).toBe(false);
    expect(lines?.[7]).toContain('*');
  });
});
