#!/usr/bin/env bun
/**
 * The merge train's cutter: the composition root. It reads `config/train.yaml`, builds the real adapters, hands them to
 * the `Cutter` and runs one verb. Everything it decides is in `lib/` and `service.ts`; this file only wires and parses.
 * The doctrine is docs/standards/ci-cd/merge-train.md.
 *
 *   tick                what the timer runs: one pass over GitHub, acting on what it finds
 *   status [--pr <n>]   where the train is; with --pr, one line for one pull request
 *   cut                 cut a train now from what is eligible
 *   abort               close the open train (members keep `ready`)
 *   eject <pr>          take one PR out of the open train and rebuild it
 *   land                merge a green train (a merge commit; refused if it moved)
 *   fix <sha>           hand in a clash fix (`Train-Fix-For: #a #b`) for the open train
 *   report [--days N]   what trains cost and how long a PR waits, from GitHub
 *   alarm               the systemd OnFailure= hook: count a failed tick, tell the leads on the third
 *
 * Every verb takes --dry-run: the plan is printed (`would: …`) and nothing is written. The write verbs run under one
 * `flock`, so a lead's `land` and the timer's `tick` never interleave (a tick that finds the lock held stops quietly).
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { FileEtags, FileState } from './adapters/state.ts';
import { GhApi } from './adapters/api.ts';
import { bunRunner } from './adapters/runner.ts';
import { GhAdapter } from './adapters/gh.ts';
import { GitAdapter } from './adapters/git.ts';
import { scopeReader } from './adapters/scope.ts';
import { FyAdapter } from './adapters/fy.ts';
import { NamespaceAdapter } from './adapters/namespace.ts';
import { sleeper, systemClock } from './adapters/clock.ts';
import { parseConfig, type TrainConfig } from './lib/config.ts';
import { dryRun } from './dry-run.ts';
import type { Ports } from './ports.ts';
import { Cutter, WrongAccount } from './service.ts';

const VERBS = ['tick', 'status', 'cut', 'abort', 'eject', 'land', 'fix', 'report', 'alarm'] as const;
type Verb = (typeof VERBS)[number];
const WRITE_VERBS: ReadonlySet<Verb> = new Set(['tick', 'cut', 'abort', 'eject', 'land', 'fix']);

interface Args {
  readonly verb: Verb;
  readonly dryRun: boolean;
  readonly pr?: number;
  readonly sha?: string;
  readonly days: number;
}

export function parseArgs(argv: readonly string[]): Args | string {
  const [verb, ...rest] = argv;
  if (verb === undefined || !(VERBS as readonly string[]).includes(verb))
    return `usage: train.ts <${VERBS.join('|')}> [--dry-run] …`;
  let dry = false;
  let pr: number | undefined;
  let sha: string | undefined;
  let days = 7;
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string;
    if (arg === '--dry-run') dry = true;
    else if (arg === '--pr') pr = Number(rest[++i]);
    else if (arg === '--days') days = Number(rest[++i]);
    else if (arg.startsWith('--')) return `unknown option ${arg}`;
    else positional.push(arg);
  }
  if (verb === 'eject') pr = Number(positional[0]);
  if (verb === 'fix') sha = positional[0];
  if (pr !== undefined && (!Number.isInteger(pr) || pr < 1)) return 'the PR number must be a positive whole number';
  if (!Number.isInteger(days) || days < 1) return '--days must be a positive whole number';
  if (verb === 'eject' && pr === undefined) return 'usage: train.ts eject <pr>';
  if (verb === 'fix' && sha === undefined) return 'usage: train.ts fix <sha>';
  return {
    verb: verb as Verb,
    dryRun: dry,
    days,
    ...(pr === undefined ? {} : { pr }),
    ...(sha === undefined ? {} : { sha }),
  };
}

const here = import.meta.dir;
const repoRoot = resolve(here, '..', '..');

function loadConfig(): TrainConfig {
  const parsed = parseConfig(Bun.YAML.parse(readFileSync(join(repoRoot, 'config', 'train.yaml'), 'utf8')));
  if (!parsed.ok) throw new Error(`config/train.yaml is refused:\n  ${parsed.errors.join('\n  ')}`);
  return parsed.value;
}

function build(config: TrainConfig, dir: string, log: (line: string) => void, readOnly: boolean): Ports {
  const api = new GhApi(config, bunRunner, sleeper, new FileEtags(join(dir, 'etags.json'), readOnly));
  const buildTree = process.env.FY_TRAIN_BUILD ?? join(repoRoot, '..', 'train-build');
  return {
    git: new GitAdapter(
      { build: buildTree, cutter: repoRoot, remote: 'origin', base: config.base },
      bunRunner,
      scopeReader,
      readOnly,
    ),
    gh: new GhAdapter(config, api, bunRunner, sleeper),
    fy: new FyAdapter(bunRunner),
    namespace: new NamespaceAdapter(config.repo, api, () => new Date()),
    state: new FileState(dir, log, () => Date.now()),
    clock: systemClock,
    log,
  };
}

/** Re-runs this command under `flock` so write verbs never interleave; a tick that finds the lock held exits 0. */
async function underLock(dir: string, argv: readonly string[], tick: boolean): Promise<number> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, 'lock');
  const wait = tick ? ['-n', '-E', '0'] : ['-w', '120'];
  const child = Bun.spawn(['flock', ...wait, lock, process.execPath, import.meta.path, ...argv], {
    env: { ...process.env, FY_TRAIN_LOCKED: '1' },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  return child.exited;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === 'string') {
    console.error(args);
    return 2;
  }
  const dir = process.env.FY_TRAIN_HOME ?? join(homedir(), '.local', 'share', 'fy-train');
  if (WRITE_VERBS.has(args.verb) && !args.dryRun && process.env.FY_TRAIN_LOCKED !== '1')
    return underLock(dir, process.argv.slice(2), args.verb === 'tick');

  const day = new Date().toISOString().slice(0, 10);
  if (!args.dryRun) mkdirSync(join(dir, 'logs'), { recursive: true, mode: 0o700 });
  const log = (line: string): void => {
    console.log(line);
    if (args.dryRun) return;
    try {
      appendFileSync(join(dir, 'logs', `${day}.log`), `${new Date().toISOString()} ${line}\n`);
    } catch {
      // a log that cannot be written must not stop a tick
    }
  };

  try {
    const config = loadConfig();
    const real = build(config, dir, log, args.dryRun);
    const cutter = new Cutter(config, args.dryRun ? dryRun(real) : real);
    switch (args.verb) {
      case 'tick':
        await cutter.tick();
        break;
      case 'status':
        for (const line of await cutter.status(args.pr)) console.log(line);
        break;
      case 'cut':
        await cutter.cut();
        break;
      case 'abort':
        await cutter.abort();
        break;
      case 'eject':
        await cutter.eject(args.pr as number);
        break;
      case 'land':
        await cutter.land();
        break;
      case 'fix':
        await cutter.fix(args.sha as string);
        break;
      case 'report':
        console.log(await cutter.report(args.days));
        break;
      case 'alarm':
        await cutter.failedTick();
        break;
    }
    return 0;
  } catch (error) {
    console.error(
      error instanceof WrongAccount
        ? `❌ ${error.message}`
        : `❌ ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    return 1;
  }
}

if (import.meta.main) process.exit(await main());
