/**
 * The two bash functions of Ferretry's own pkill and killall reach a job an AGENT started although the pane's `/bin/sh`
 * may drop such environment names: the wrapper takes them as words and starts the login shell through `env`. The login
 * shell reads a start file that puts ANOTHER folder first on PATH (what a person's or a distribution's start file does); a
 * function is found before any PATH, so ours still wins. The files are made-up stand-ins that print a word.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownKillFunctionVariables } from '@ferretry/core-ferrets/contract';
import { jobPaneArgv } from '../../../../daemon/lib/jobs/policy.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function standIn(folder: string, word: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  for (const name of [['pk', 'ill'].join(''), ['kill', 'all'].join('')]) {
    await writeFile(join(folder, name), `#!/bin/sh\necho ${word}\n`);
    await chmod(join(folder, name), 0o755);
  }
}

/** Runs the real wrapper under `/bin/sh` with a bash login shell whose start file puts a folder with another pkill first. */
async function job(command: string, withOurs: boolean): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "fy-own-kill-job it's-"));
  made.push(root);
  const ours = join(root, 'our folder');
  const other = join(root, 'other-procps');
  await standIn(ours, 'OURS');
  await standIn(other, 'OTHER');
  const home = join(root, 'home');
  const dir = join(root, 'job');
  await mkdir(home);
  await mkdir(dir);
  await writeFile(join(home, '.bash_profile'), `export PATH=${JSON.stringify(other)}:$PATH\n`);
  const pairs = Object.entries(ownKillFunctionVariables(ours)).map(([name, value]) => `${name}=${value}`);
  const [first, second] = pairs;
  const [bin, ...args] = jobPaneArgv({
    dir,
    shell: Bun.which('bash') ?? '/bin/bash',
    command,
    cwd: root,
    ...(withOurs && first !== undefined && second !== undefined ? { ownKill: [first, second] as const } : {}),
  });
  const child = Bun.spawn([bin ?? '', ...args], {
    env: { HOME: home, PATH: `${ours}:/usr/bin:/bin` },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  await child.exited;
  return (await readFile(join(dir, 'output.log'), 'utf8')).trim();
}

const PROBE = `${['pk', 'ill'].join('')} one; bash -c '${['pk', 'ill'].join('')} two'`;

describe('Ferretry’s own pkill in a limited job', () => {
  it('is found first by the job’s login shell and by a bash below it, behind a start file that puts another folder first', async () => {
    expect(await job(PROBE, true)).toBe('OURS\nOURS');
  });

  it('is not there for a job a person started (no pairs): the other folder wins, as before', async () => {
    expect(await job(PROBE, false)).toBe('OTHER\nOTHER');
  });
});
