/**
 * A polite stop against a REAL tmux and small programs that leave as real harnesses do: one at the first interrupt key (Codex), one that says
 * "ctrl+c again to exit" and wants a second (Claude Code 2.1.353, the row as it draws it, with its own words at the far side), one that never says it.
 * Each notes every key it got in a file. The tmux server is a PRIVATE one on a socket in a temp folder, and only it is ended.
 */
import { afterEach, describe, it } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildEnvironment } from '@ferretry/core-vault/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import should from 'should';
import { paneProcessHost } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

const TMUX = Bun.which('tmux');
const ASK = 'ctrl+c again to exit';
/** The row as Claude Code draws it: what it asks, and at the far side the effort it runs with. */
const ASKING_ROW = `  ${ASK}                                      ◐ medium · /effort`;
const FERRET = ferretId('abcd');
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A program that notes each interrupt, answers it with `row`, and leaves by itself at key number `leavesAt` (0: never). */
const program = (keys: string, leavesAt: number, row: string): string =>
  [
    '#!/usr/bin/env bash',
    'n=0',
    `press() { n=$((n + 1)); echo "$1" >> '${keys}'; if [ "$n" = ${String(leavesAt)} ]; then exit 0; fi; printf '\\033[H\\033[2J%s\\n' '${row}'; }`,
    "trap 'press program' INT",
    `echo ready > '${keys}.ready'`,
    'while :; do sleep 0.05; done',
  ].join('\n');

async function world(leavesAt: number, row: string, options: { readonly graceMs: number; readonly after?: string }) {
  if (TMUX === null) throw new Error('tmux is required for this test and was not found');
  const root = await mkdtemp(join(tmpdir(), 'fy-stop-again-'));
  const tmux = new BunTmuxProcess(TMUX, join(root, 's'));
  cleanups.push(async () => {
    await tmux.execute(['kill-server']);
    await rm(root, { recursive: true, force: true });
  });
  const keys = join(root, 'keys');
  const file = join(root, 'agent.sh');
  await writeFile(file, program(keys, leavesAt, row));
  await chmod(file, 0o755);
  const outer = join(root, 'outer.sh');
  await writeFile(outer, `trap : INT\nbash '${file}'\n${options.after?.replaceAll('KEYS', keys) ?? ''}\n`);
  const spawn = bunSpawn(process.env as Record<string, string>, () => ({
    open: () => ({ PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: root }),
    searchPathOf: () => undefined,
  }));
  const asked: (readonly string[])[] = [];
  const runner = new TmuxRunner({
    tmux: {
      execute: async args => {
        asked.push(args);
        return await tmux.execute(args);
      },
    },
    spawn,
    socketPath: join(root, 's'),
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
    processes: paneProcessHost(spawn),
    sleep: async ms => await Bun.sleep(ms),
    politeGraceMs: options.graceMs,
    treeEnd: { stepMs: 1_000, pollMs: 25 },
  });
  const started = await runner.start({
    ferret: FERRET,
    command: options.after === undefined ? ['bash', file] : ['sh', outer],
    cwd: fenced(root),
    env: Object.freeze({ names: [] }) as unknown as ChildEnvironment,
  });
  if (!started.ok) throw new Error(`the pane did not start: ${JSON.stringify(started.error)}`);
  await waitFor(
    async () => (await readFile(`${keys}.ready`, 'utf8').catch(() => '')) !== '',
    'the program to be ready',
  );
  const stop = async (asksAgain?: readonly string[]) => {
    const from = performance.now();
    await runner.stop(started.value.handle, 'polite', FERRET, asksAgain);
    return performance.now() - from;
  };
  const got = async () => (await readFile(keys, 'utf8').catch(() => '')).split('\n').filter(line => line !== '');
  const gone = async () => (await tmux.execute(['has-session', '-t', `=fy-${FERRET}`])).code !== 0;
  return { stop, got, gone, asked };
}

/** Far more than a stop needs, far less than the grace it must not spend. */
const GRACE = 20_000;
const SOON = 10_000;

describe('a polite stop of a program that leaves by itself', () => {
  it('should not wait for the terminal, which outlives its program, when one key was enough', async () => {
    const { stop, got, gone } = await world(1, ASKING_ROW, { graceMs: GRACE });
    should(await stop()).be.below(SOON);
    should(await got()).eql(['program']);
    should(await gone()).equal(true);
  }, 60_000);

  it('should press once more when the program asks for it, and be over when it left', async () => {
    const { stop, got, gone } = await world(2, ASKING_ROW, { graceMs: GRACE });
    should(await stop(['ctrl+c again to close', ASK])).be.below(SOON);
    should(await got()).eql(['program', 'program']);
    should(await gone()).equal(true);
  }, 60_000);
});

describe('a polite stop presses no key more than it was asked for', () => {
  it('should press once and end it by force after the grace when nothing on the screen asks, or the harness named no words', async () => {
    for (const [row, words] of [
      ['  bypass permissions on', [ASK]],
      [`the manual says ${ASK}`, [ASK]],
      [`  ${ASK} is what it says`, [ASK]],
      [ASKING_ROW, undefined],
    ] as const) {
      const { stop, got, gone } = await world(2, row, { graceMs: 700 });
      await stop(words);
      should(await got()).eql(['program']);
      should(await gone()).equal(true);
    }
  }, 60_000);

  it('should stop asking after a few presses when the program only goes on to ask', async () => {
    const { stop, got, gone } = await world(0, ASKING_ROW, { graceMs: 4_000 });
    await stop([ASK]);
    should(await got()).eql(['program', 'program', 'program', 'program']);
    should(await gone()).equal(true);
  }, 60_000);

  it('should give no key to what runs in the terminal after the program left, though its words still stand there', async () => {
    const after = [
      `printf '%s\\n' '${ASKING_ROW}'`,
      `exec bash -c 'trap "echo shell >> KEYS" INT; echo here >> KEYS; while :; do sleep 0.05; done'`,
    ].join('\n');
    const { stop, got, gone } = await world(1, ASKING_ROW, { graceMs: 1_500, after });
    await stop([ASK]);
    should(await got()).eql(['program', 'here']);
    should(await gone()).equal(true);
  }, 60_000);
});
