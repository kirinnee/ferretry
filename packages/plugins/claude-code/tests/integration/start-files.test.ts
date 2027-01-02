/**
 * OUR PARTS IN CLAUDE'S START FILES (`daemon/lib/harness/start-file.ts`): the two start hooks, run as Claude runs them (`sh -c <text>`),
 * against a start file that an older Claude does not empty. Claude hands the whole text to the shell of EVERY command as one argument,
 * so a text that grows at each start and compaction ends with no command at all: what is proved here is that it does not grow, that
 * what others wrote stays, and that a real shell takes it.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWN_KILL_ENV, OWN_KILL_LOOK_ENV } from '@ferretry/core-ferrets/contract';
import { claudeProjectToolsCommand } from '../../daemon/lib/harness/project-tools-hook.ts';
import { claudeOwnKillCommand } from '../../daemon/lib/harness/signal-hook.ts';
import { withoutOwnParts } from '../../daemon/lib/harness/start-file.ts';

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fy-start it's-"));
  for (const folder of ['own', 'look', 'session', 'memory']) mkdirSync(join(root, folder));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PATH = process.env.PATH ?? '/usr/bin:/bin';
const HOOKS = { 'own-kill': claudeOwnKillCommand(), 'project-tools': claudeProjectToolsCommand() } as const;
type Hook = keyof typeof HOOKS;

let files = 0;
/** One conversation's folder with one start file in it that says `before`. */
function startFile(before?: string): string {
  files += 1;
  const folder = join(root, `conversation-${files}`);
  mkdirSync(folder);
  const file = join(folder, 'sessionstart-hook-1.sh');
  if (before !== undefined) writeFileSync(file, before);
  return file;
}
function run(hook: Hook, file: string): string {
  const done = Bun.spawnSync(['sh', '-c', HOOKS[hook]], {
    env: {
      PATH,
      CLAUDE_ENV_FILE: file,
      [OWN_KILL_ENV]: join(root, 'own'),
      [OWN_KILL_LOOK_ENV]: join(root, 'look'),
      FY_MEDIA_DIR: join(root, 'session/media'),
      FY_SESSION_ID: 'made-up',
      XDG_RUNTIME_DIR: join(root, 'memory'),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect([done.exitCode, done.stdout.length, done.stderr.length]).toEqual([0, 0, 0]);
  return readFileSync(file, 'utf8');
}
/** The part as the hooks before this wrote it: the same text without its first and last line. */
const former = (text: string): string => text.replaceAll(/^: ferretry .* (?:begin|end)\n/gmu, '');
/** What Claude does with the text for each command: one argument of a new shell. */
function command(text: string, shell = 'bash'): string {
  try {
    const done = Bun.spawnSync([Bun.which(shell) ?? shell, '-c', `${text}\necho "the shell works"`], {
      env: { PATH, HOME: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return new TextDecoder().decode(done.stdout).trim();
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}
const shells = ['bash', 'zsh'].filter(name => Bun.which(name) !== null);

describe('a start hook that runs again and again on one file', () => {
  for (const hook of ['own-kill', 'project-tools'] as const) {
    test(`${hook}: 30 runs leave one copy, and every line of somebody else stays where it was`, () => {
      // The person's last line has no line break of its own.
      const file = startFile('export LANTERN=1\n# the last line');
      chmodSync(file, 0o640);
      const once = run(hook, file);
      for (let more = 1; more < 30; more += 1) expect(run(hook, file)).toBe(once);
      expect(once).toStartWith(`export LANTERN=1\n# the last line\n: ferretry ${hook} begin\n`);
      expect(once.split(`: ferretry ${hook} begin`)).toHaveLength(2);
      // Written beside and moved: nothing is left beside it, and the file is as open or closed as it was.
      expect(readdirSync(join(file, '..'))).toEqual(['sessionstart-hook-1.sh']);
      expect(statSync(file).mode & 0o777).toBe(0o640);
      for (const shell of shells) expect(command(once, shell)).toBe('the shell works');
    });
  }

  test('both hooks on one file keep one copy each, and a line written after them stays', () => {
    const file = startFile();
    run('own-kill', file);
    writeFileSync(file, `${run('project-tools', file)}export KETTLE=1\n`);
    for (let more = 0; more < 5; more += 1) {
      run('own-kill', file);
      run('project-tools', file);
    }
    const text = readFileSync(file, 'utf8');
    expect(text.match(/^: ferretry .*$/gmu)).toEqual([
      ': ferretry own-kill begin',
      ': ferretry own-kill end',
      ': ferretry project-tools begin',
      ': ferretry project-tools end',
    ]);
    expect(text).toStartWith('export KETTLE=1\n');
    expect(withoutOwnParts(text)).toBe('export KETTLE=1\n');
  });

  test('the tools hook also takes out what it left there itself before its part had a first and a last line', () => {
    const part = former(run('project-tools', startFile()));
    const file = startFile(`export LANTERN=1\n${part.repeat(28)}export KETTLE=1\n`);
    expect(statSync(file).size).toBeGreaterThan(300 * 1024);
    const now = run('project-tools', file);
    expect(now).toStartWith('export LANTERN=1\nexport KETTLE=1\n: ferretry project-tools begin\n');
    expect(former(now)).toBe(`export LANTERN=1\nexport KETTLE=1\n${part}`);
  });
});

describe('a file that grew under the hooks of before', () => {
  test.if(process.platform === 'linux')(
    'Linux refuses every command with it, and takes one again once our parts are out',
    () => {
      const part = former(run('own-kill', startFile()) + run('project-tools', startFile()));
      const grown = `export LANTERN=1\n${part.repeat(23)}`;
      expect(grown.length).toBeGreaterThan(340 * 1024);
      expect(command(grown)).toBe('E2BIG');
      expect(withoutOwnParts(grown)).toBe('export LANTERN=1\n');
      const file = startFile(withoutOwnParts(grown));
      run('own-kill', file);
      const text = run('project-tools', file);
      expect(text.length).toBeLessThan(20 * 1024);
      for (const shell of shells) expect(command(text, shell)).toBe('the shell works');
    },
  );
});
