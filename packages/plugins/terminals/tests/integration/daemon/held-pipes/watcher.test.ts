import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HELD_PIPE_LIMITS } from '../../../../contract/held-pipes.ts';
import { runScript } from '../../../../daemon/lib/held-pipes/launch-line.ts';
import { hostProof } from '../support/held-fixture.ts';
import { waitFor } from '../support/wait-for.ts';

// The holder script run by itself (no tmux), under each shell this box has: the watcher's "ask again at every look" is a property of the
// script AND of the shell that reads it. dash is the usual sh; bash is what a nix shell (or a Mac's sh) is.
const SHELLS = [
  ...new Set(
    ['/usr/bin/dash', '/bin/dash', Bun.which('bash') ?? '/bin/bash']
      .filter(path => existsSync(path))
      .map(path => realpathSync(path)),
  ),
];
const tool = (name: string): string => Bun.which(name) as string;
const TOOLS = {
  sh: '',
  setsid: tool('setsid'),
  sleep: tool('sleep'),
  du: tool('du'),
  stat: tool('stat'),
  mv: tool('mv'),
  rm: tool('rm'),
};
const roots: string[] = [];
const holders: { proc: { kill(signal?: number | string): void }; dir: string }[] = [];
afterEach(async () => {
  for (const h of holders.splice(0)) {
    // Only what this test started: its holder, and the agent whose number its own pid file names (the agent leads its own group).
    h.proc.kill('SIGKILL');
    const agent = Number((await readFile(join(h.dir, 'pid'), 'utf8').catch(() => '')).trim());
    if (agent > 0 && (await hostProof.startOf(agent)) !== undefined) {
      try {
        process.kill(-agent, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function startHolder(sh: string, root: string, name: string, everyMs = 1_000) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  Bun.spawnSync(['mkfifo', join(dir, 'in')]);
  const limits = {
    ...HELD_PIPE_LIMITS,
    nobodyAfterMs: 2_000,
    quietAfterMs: 2_000,
    watcherEveryMs: everyMs,
    stopGraceMs: 500,
  };
  writeFileSync(
    join(dir, 'run'),
    runScript({ generation: name, work: dir, argv: [TOOLS.sleep, '300'], tools: { ...TOOLS, sh }, limits }),
  );
  const proc = Bun.spawn([sh, './run'], {
    cwd: dir,
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { PATH: '/nonexistent' },
  });
  holders.push({ proc, dir });
  return { proc, dir };
}
const text = (path: string): string => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
};
const childrenOf = (pid: number): number[] =>
  text(`/proc/${pid}/task/${pid}/children`).split(' ').filter(Boolean).map(Number);

for (const sh of SHELLS) {
  test(`${sh}: a limit the holder cannot hear is asked again at every look, and a holder killed hard ends its watcher without a signal to anybody`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'held-watcher-'));
    roots.push(root);
    const { proc, dir } = startHolder(sh, root, 'deaf');
    const holder = proc.pid;
    await waitFor(() => text(join(dir, 'pid')) !== '' && childrenOf(holder).length === 2, 'agent and watcher started');
    const agent = Number(text(join(dir, 'pid')));
    const watcher = childrenOf(holder).find(pid => pid !== agent) as number;
    expect(watcher).toBeGreaterThan(0);
    // A stopped shell keeps every signal pending: it hears nothing, the same as a signal that was lost.
    process.kill(holder, 'SIGSTOP');
    await waitFor(() => text(join(dir, 'ended')) === 'nobody-came', 'the watcher gives its reason', { within: 20_000 });
    const written = (await stat(join(dir, 'ended'))).mtimeMs;
    // It keeps asking (it is still there after more looks) and never writes its reason a second time.
    await Bun.sleep(2_500);
    expect(await hostProof.startOf(watcher)).toBeDefined();
    expect((await stat(join(dir, 'ended'))).mtimeMs).toBe(written);
    // The holder dies without a word: the watcher's next look finds another parent and ends itself. Nobody is signalled.
    process.kill(holder, 'SIGKILL');
    await waitFor(async () => (await hostProof.startOf(watcher)) === undefined, 'the watcher ended itself', {
      within: 10_000,
    });
    expect(await hostProof.startOf(agent)).toBeDefined();
    expect(text(join(dir, 'ended'))).toBe('nobody-came');
  });

  test(`${sh}: sixty holders at once, every limit ends its agent (a lost HUP left one lying beside its reason before)`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'held-watcher-'));
    roots.push(root);
    const all = Array.from({ length: 60 }, (_, index) => startHolder(sh, root, `h${index}`));
    await waitFor(() => all.every(h => text(join(h.dir, 'exit')) !== ''), 'every holder wrote its exit', {
      within: 60_000,
    });
    for (const h of all) expect(text(join(h.dir, 'ended'))).toBe('nobody-came');
  });
}
