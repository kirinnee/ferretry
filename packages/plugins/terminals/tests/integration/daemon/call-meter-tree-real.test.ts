/** The command tree against the real kernel's /proc (Linux): a shell that starts direnv > bash > bun, and one process that runs another program. */
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BURN, callArgv, linux } from './support/real-call.ts';

/** A program that calls itself `name`: a link to bash (comm is the link's name). Its words are what the meter reads; nothing here is a real nix or direnv. */
const bash = Bun.which('bash');

describe.skipIf(!linux || bash === null)('the command tree on a real machine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-tree-'));
  for (const name of ['direnv', 'nix']) symlinkSync(bash as string, join(dir, name));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const words = (r: { tree: readonly { words: readonly string[] }[] | null }): string[] =>
    (r.tree ?? []).map(t => t.words.join('>'));
  const isBun = (w: string): boolean => w.endsWith('>bun') || w.endsWith('>node'); // bun may name its main thread MainThread

  it('puts the CPU of a shell that starts direnv > bash > bun on the stack of the program that used it, at least and never above the truth', async () => {
    const inner = `${bash} -c '"$0" -e "$1"; true' ${process.execPath} '${BURN}'; true`;
    const { row, said } = await callArgv([join(dir, 'direnv'), '-c', inner]);
    expect(row).toMatchObject({ how: 'seen', away: false });
    const tree = row.tree ?? [];
    const sum = tree.reduce((n, t) => n + t.cpuMs, 0);
    expect(sum).toBeLessThanOrEqual(row.cpuMs as number);
    expect(sum).toBeLessThanOrEqual(said + 50);
    const burner = tree.find(t => isBun(t.words.join('>')));
    expect(words(row)).toContain('direnv');
    expect(burner?.words.slice(0, 2)).toEqual(['direnv', 'bash']);
    expect(burner?.cpuMs).toBeGreaterThan(said * 0.6);
    expect(burner?.cpuMs).toBeLessThanOrEqual(said + 50);
    expect(tree[0]).toBe(burner); // the largest stack is the burner: that is what cost the time
    expect(burner?.peakBytes).toBeGreaterThan(0);
    expect(burner?.selfMs).toBeGreaterThan(0); // nothing runs under the burner
    console.log(JSON.stringify({ said, tree }));
  });

  it('moves the CPU of a process that runs another program to the word it has now', async () => {
    // `nix` (a link to bash) does a little, then becomes bun (exec): one process, two words
    const inner = `sleep 1.5; exec ${process.execPath} -e '${BURN}'`;
    const { row, said } = await callArgv([join(dir, 'nix'), '-c', inner]);
    expect(row).toMatchObject({ how: 'seen', away: true });
    const tree = row.tree ?? [];
    expect(tree.reduce((n, t) => n + t.cpuMs, 0)).toBeLessThanOrEqual(said + 50);
    console.log(JSON.stringify({ said, tree }));
    expect(tree.some(t => ['bun', 'node'].includes(t.words.join('>')) && t.cpuMs > said * 0.6)).toBe(true); // a one-word stack: the program itself, below nothing
  });
});
