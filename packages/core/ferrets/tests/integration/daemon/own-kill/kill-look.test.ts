import { afterAll, beforeAll, expect, test } from 'bun:test';
import { endMarkedProcesses, markedEnvironment, newMark } from '../../../support/end-marked-processes.ts';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killLookScript } from '../../../../daemon/lib/own-kill/look.ts';

/**
 * The look a ferret's plain `kill` asks, against MADE-UP processes only: real `sleep` children of this test, a made-up cgroup file
 * per process (the generator's `cgroupFile` seam: a function argument, no environment switch), a copy of `sh` named `systemd`
 * and a copy of `sh` named `tmux: server` (the name tmux gives itself). The program only reads: every test also proves that every
 * made-up process is still alive afterwards. No number here is a real system number, and the list of protected kinds is made up too.
 */
const STEM = 'ferretry_fleet';
const SLICE_PARENT = '/user.slice/user-1000.slice/user@1000.service/ferretry_fleet.slice';
/** systemd writes a dash in a unit name as backslash x2d. */
const OWN_STEP = 'my0x\\x2dabc';
const OWN_ID = 'my0x-abc';
const OTHER_STEP = 'zz9y\\x2d123';
const OTHER_ID = 'zz9y-123';
const ownPath = `${SLICE_PARENT}/${STEM}-${OWN_STEP}.slice/ferretry-agent-${OWN_ID}-abcdef12.scope`;
const otherPath = `${SLICE_PARENT}/${STEM}-${OTHER_STEP}.slice/ferretry-agent-${OTHER_ID}-abcdef12.scope`;
const DAEMON_PATH = '/user.slice/user-1000.slice/user@1000.service/ferretry.service';
const VOICE_PATH = `${SLICE_PARENT}/${STEM}-voice.slice/run-p1-i1.scope`;
/** A value no environment holds: it must never appear in anything the program prints. */
const CANARY = 'canary-of-this-test-only';

let root: string;
let look: string;
let systemdCopy: string;
let tmuxCopy: string;
const kids: { kill: () => void; pid: number }[] = [];
const mark = newMark();

const stateOf = (pid: number): string | undefined => {
  try {
    const line = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    return line.slice(line.lastIndexOf(')') + 2, line.lastIndexOf(')') + 3);
  } catch {
    return undefined;
  }
};
const alive = (pid: number): boolean => stateOf(pid) !== undefined && stateOf(pid) !== 'Z';
const startOf = (pid: number): string => {
  const line = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
  return (
    line
      .slice(line.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/u)[19] ?? ''
  );
};
const childrenOf = (pid: number): number[] => {
  try {
    return readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, 'utf8')
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
};

const place = (pid: number | 'self', path: string): void => {
  mkdirSync(join(root, 'cg', String(pid)), { recursive: true });
  writeFileSync(join(root, 'cg', String(pid), 'cgroup'), `0::${path}\n`);
};

/** One made-up process of `kind`, placed in `path` (none: no cgroup file, so its group cannot be read). */
function made(argv: readonly string[], options: { path?: string; env?: Record<string, string> } = {}): number {
  const child = Bun.spawn([...argv], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: markedEnvironment(mark, { PATH: process.env.PATH, ...options.env }),
  });
  kids.push(child);
  if (options.path !== undefined) place(child.pid, options.path);
  return child.pid;
}
const sleeper = (path?: string, env?: Record<string, string>): number =>
  made(['sleep', '60'], { ...(path === undefined ? {} : { path }), ...(env === undefined ? {} : { env }) });
/** A process of its own group (its number is the group's): `setsid` makes it the leader. */
const leader = (argv: readonly string[], path?: string): number =>
  made(['setsid', ...argv], { ...(path === undefined ? {} : { path }) });

const writeLook = (daemon?: { pid: number; start: string }): void => {
  writeFileSync(
    look,
    killLookScript({
      stem: STEM,
      cgroupFile: { before: `${root}/cg/`, after: '/cgroup' },
      ...(daemon === undefined ? {} : { daemon }),
    }),
  );
  chmodSync(look, 0o755);
};

interface Run {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  /** The refused words, in the order they were written. */
  readonly refused: string[];
  readonly sentence: string;
}
function run(
  args: readonly (number | string)[],
  self: string | null = ownPath,
  path = '/usr/bin:/bin',
  extra: Record<string, string> = {},
): Run {
  rmSync(join(root, 'cg', 'self'), { recursive: true, force: true });
  if (self !== null) place('self', self);
  const result = Bun.spawnSync([path === '/usr/bin:/bin' ? 'sh' : '/bin/sh', look, ...args.map(String)], {
    env: { PATH: path, FY_SESSION_ID: OWN_ID, ZZ_CANARY: CANARY, ...extra },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out = new TextDecoder().decode(result.stdout);
  const lines = out.split('\n').filter(Boolean);
  return {
    code: result.exitCode,
    out,
    err: new TextDecoder().decode(result.stderr),
    // an answer names a refused word by its PLACE in the line (R 3): the words here are the ones that were given
    refused: lines.filter(l => l.startsWith('R ')).map(l => String(args[Number(l.slice(2)) - 1])),
    sentence: lines.find(l => l.startsWith('M '))?.slice(2) ?? '',
  };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-kill-look-'));
  look = join(root, 'kill-look');
  mkdirSync(join(root, 'cg'), { recursive: true });
  systemdCopy = join(root, 'systemd');
  copyFileSync('/bin/sh', systemdCopy);
  chmodSync(systemdCopy, 0o755);
  tmuxCopy = join(root, 'tmux: server');
  copyFileSync('/bin/sh', tmuxCopy);
  chmodSync(tmuxCopy, 0o755);
  writeLook();
});

afterAll(() => {
  for (const kid of kids) kid.kill();
  endMarkedProcesses(mark);
  rmSync(root, { recursive: true, force: true });
});

const everyoneAlive = (): void => {
  for (const kid of kids) expect(alive(kid.pid)).toBe(true);
};

test('what no one protects is not named: this ferret’s own processes, a person’s own, one in no ferret’s group', () => {
  const own = sleeper(ownPath);
  const people = sleeper('/user.slice/user-1000.slice/session-3.scope');
  const answer = run([own, people]);
  expect(answer).toMatchObject({ code: 0, out: '', refused: [] });
  everyoneAlive();
});

test('systemd is found by what it is, not by its number', () => {
  const stand = made([systemdCopy, '-c', 'sleep 60 & wait'], { path: '/init.scope' });
  const answer = run([stand]);
  expect(answer.code).toBe(0);
  expect(answer.refused).toEqual([String(stand)]);
  expect(answer.sentence).toContain(`${String(stand)} (systemd)`);
  everyoneAlive();
});

test('every tmux server is protected, a copy of sh that carries the name', () => {
  const tmux = made([tmuxCopy, '-c', 'sleep 60 & wait'], { path: ownPath });
  const answer = run([tmux]);
  expect(answer.refused).toEqual([String(tmux)]);
  expect(answer.sentence).toContain('(a tmux server)');
  everyoneAlive();
});

test('this home’s daemon is protected by number AND start time, and what it started in its own cgroup (the voice host)', () => {
  const daemon = made(['sh', '-c', 'sleep 60 & wait'], { path: DAEMON_PATH });
  const [voice] = ((): number[] => {
    for (let tries = 0; tries < 60; tries += 1) {
      const found = childrenOf(daemon);
      if (found.length > 0) return found;
      Bun.sleepSync(50);
    }
    throw new Error('the made-up voice host did not appear');
  })();
  if (voice === undefined) throw new Error('no voice host');
  place(voice, DAEMON_PATH);
  writeLook({ pid: daemon, start: startOf(daemon) });
  expect(run([daemon, voice]).refused).toEqual([String(daemon), String(voice)]);
  // with limits on it stands in the voice slice, below the ferrets' one: still Ferretry's, and no ferret's
  place(voice, VOICE_PATH);
  const fenced = run([voice]);
  expect(fenced.refused).toEqual([String(voice)]);
  expect(fenced.sentence).toContain("this computer's Ferretry daemon");
  // the same number with another start time is another process: not the daemon
  writeLook({ pid: daemon, start: '1' });
  expect(run([daemon, voice]).refused).toEqual([]);
  writeLook();
  everyoneAlive();
});

test('another ferret’s process is refused, and the sentence names whose it is and the way', () => {
  const theirs = sleeper(otherPath);
  const answer = run([theirs]);
  expect(answer.refused).toEqual([String(theirs)]);
  expect(answer.sentence).toContain(`${String(theirs)} (ferret ${OTHER_ID})`);
  expect(answer.sentence).toContain('fy stop <its id>');
  expect(answer.sentence).toContain('your lead or the agenda');
  everyoneAlive();
});

test('a mixed line names only what is protected: own and a person’s go on', () => {
  const own = sleeper(ownPath);
  const person = sleeper();
  const theirs = sleeper(otherPath);
  const stand = made([systemdCopy, '-c', 'sleep 60 & wait']);
  expect(run([own, theirs, person, stand]).refused).toEqual([String(theirs), String(stand)]);
  everyoneAlive();
});

test('the operand -1 is refused (it means everything); 0 and -0 are this ferret’s own group and stay free', () => {
  const answer = run(['-1', '0', '-0', '00']);
  expect(answer.refused).toEqual(['-1']);
  expect(answer.sentence).toContain('-1 (every process)');
});

test('a number with zeros in front is the same number, and is answered as it was written', () => {
  const theirs = sleeper(otherPath);
  const written = `0000${String(theirs)}`;
  expect(run([written]).refused).toEqual([written]);
});

test('a word that is no number is left to the real kill: nothing is asked about it', () => {
  const theirs = sleeper(otherPath);
  expect(run(['%1', 'abc', 'x1', '--', String(theirs)]).refused).toEqual([String(theirs)]);
});

test('a group number is refused when it holds a protected process, and only then', () => {
  // a group of its own whose leader is a made-up systemd: the group holds systemd
  const holdsSystemd = leader([systemdCopy, '-c', 'sleep 60 & wait']);
  // a group of another ferret's
  const theirGroup = leader(['sleep', '60'], otherPath);
  // this ferret's own group: free
  const ownGroup = leader(['sleep', '60'], ownPath);
  // a person's group: free
  const personsGroup = leader(['sleep', '60']);
  const answer = run([
    `-${String(holdsSystemd)}`,
    `-${String(theirGroup)}`,
    `-${String(ownGroup)}`,
    `-${String(personsGroup)}`,
  ]);
  expect(answer.refused).toEqual([`-${String(holdsSystemd)}`, `-${String(theirGroup)}`]);
  expect(answer.sentence).toContain('its group holds systemd');
  expect(answer.sentence).toContain(`its group holds ferret ${OTHER_ID}`);
  everyoneAlive();
});

test('a process whose group cannot be read is refused only when its environment names another ferret', () => {
  const other = sleeper(undefined, { FY_SESSION_ID: OTHER_ID, ZZ_CANARY: CANARY });
  const same = sleeper(undefined, { FY_SESSION_ID: OWN_ID });
  const none = sleeper();
  const answer = run([other, same, none]);
  expect(answer.refused).toEqual([String(other)]);
  expect(answer.sentence).toContain(`${String(other)} (ferret ${OTHER_ID})`);
  // the value is compared and never shown
  expect(answer.out + answer.err).not.toContain(CANARY);
});

test('without a group of its own (the Warden, a stray) the rule about other ferrets still holds, by the id of its shell', () => {
  const theirs = sleeper(otherPath);
  const mine = sleeper(ownPath);
  const stand = made([systemdCopy, '-c', 'sleep 60 & wait']);
  // this program's own id (FY_SESSION_ID) is the one that is NOT another ferret's; the id is compared and never printed
  const answer = run([theirs, mine, stand], null);
  expect(answer.refused).toEqual([String(theirs), String(stand)]);
  expect(answer.sentence).toContain(`ferret ${OTHER_ID}`);
  expect(answer.out + answer.err).not.toContain(CANARY);
  everyoneAlive();
});

test('a number with blanks round it or a plus in front is the number bash reads, and is answered as it was written', () => {
  const theirs = sleeper(otherPath);
  const words = [`   ${String(theirs)}`, `+${String(theirs)}`, `${String(theirs)} `, `\t0${String(theirs)}`];
  expect(run(words).refused).toEqual(words);
  const mine = sleeper(ownPath);
  expect(run([`  ${String(mine)}`, `+${String(mine)}`]).refused).toEqual([]);
  everyoneAlive();
});

test('a word that begins with digits is that number (zsh reads "1181-1190" as 1181), also as a group', () => {
  const theirs = sleeper(otherPath);
  const mine = sleeper(ownPath);
  const holdsSystemd = leader([systemdCopy, '-c', 'sleep 60 & wait']);
  const words = [`${String(theirs)}-1190`, `${String(mine)}-1190`, `-${String(holdsSystemd)}-5`, `x${String(theirs)}`];
  expect(run(words).refused).toEqual(words.filter((_, at) => at === 0 || at === 2));
  everyoneAlive();
});

test('a word with a line break, a carriage return, a tab or a form feed in front is read as the number bash reads, answered by its place', () => {
  const theirs = sleeper(otherPath);
  const mine = sleeper(ownPath);
  const words = [
    `\n${String(theirs)}`,
    `\r${String(theirs)}`,
    `\v${String(theirs)}`,
    `\f${String(theirs)}`,
    String(mine),
    `\n${String(mine)}`,
  ];
  const answer = run(words);
  expect(answer.refused).toEqual(words.slice(0, 4));
  // one R line per refused word, each with a place and nothing else: no word text can break an answer in two
  expect(answer.out.split('\n').filter(l => l.startsWith('R '))).toEqual(['R 1', 'R 2', 'R 3', 'R 4']);
  everyoneAlive();
});

test('a group number is read by the real pgrep -g when it answers: asked once for each group of the line', () => {
  const stand = made([systemdCopy, '-c', 'sleep 60 & wait']);
  const tools = join(root, 'tools-pgrep');
  mkdirSync(tools, { recursive: true });
  const found = Bun.which('tr');
  if (found !== null && !existsSync(join(tools, 'tr'))) symlinkSync(found, join(tools, 'tr'));
  const log = join(root, 'pgrep.log');
  writeFileSync(log, '');
  // a made-up pgrep: logs what it is asked and lists made-up members
  writeFileSync(
    join(tools, 'pgrep'),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PGREP_LOG"\n[ "$1" = -g ] || exit 2\nprintf "%s\\n" $PGREP_MEMBERS\nexit 0\n',
  );
  chmodSync(join(tools, 'pgrep'), 0o755);
  const group = 4242424;
  const answer = run([`-${String(group)}`, '-4242425'], ownPath, tools, {
    PGREP_LOG: log,
    PGREP_MEMBERS: String(stand),
  });
  expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toEqual([`-g ${String(group)}`, '-g 4242425']);
  // both made-up groups "hold" the made-up systemd, so both are refused, by place
  expect(answer.out.split('\n').filter(l => l.startsWith('R '))).toEqual(['R 1', 'R 2']);
  expect(answer.sentence).toContain('its group holds systemd');
  everyoneAlive();
});

test('a pgrep that answers 2 (it does not know -g) sends that group to the pass over /proc, which answers', () => {
  const holdsSystemd = leader([systemdCopy, '-c', 'sleep 60 & wait']);
  const tools = join(root, 'tools-pgrep-two');
  mkdirSync(tools, { recursive: true });
  const found = Bun.which('tr');
  if (found !== null && !existsSync(join(tools, 'tr'))) symlinkSync(found, join(tools, 'tr'));
  const log = join(root, 'pgrep-two.log');
  writeFileSync(log, '');
  writeFileSync(join(tools, 'pgrep'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PGREP_LOG"\nexit 2\n');
  chmodSync(join(tools, 'pgrep'), 0o755);
  const answer = run([`-${String(holdsSystemd)}`], ownPath, tools, { PGREP_LOG: log });
  expect(readFileSync(log, 'utf8').split('\n').filter(Boolean)).toEqual([`-g ${String(holdsSystemd)}`]);
  expect(answer.refused).toEqual([`-${String(holdsSystemd)}`]);
  everyoneAlive();
});

test('a group number is read without pgrep as well (a machine that has none, or one that does not know -g)', () => {
  const holdsSystemd = leader([systemdCopy, '-c', 'sleep 60 & wait']);
  const ownGroup = leader(['sleep', '60'], ownPath);
  const tools = join(root, 'tools');
  mkdirSync(tools, { recursive: true });
  for (const tool of ['tr']) {
    const found = Bun.which(tool);
    if (found !== null && !existsSync(join(tools, tool))) symlinkSync(found, join(tools, tool));
  }
  const answer = run([`-${String(holdsSystemd)}`, `-${String(ownGroup)}`], ownPath, tools);
  expect(answer.refused).toEqual([`-${String(holdsSystemd)}`]);
  expect(answer.sentence).toContain('its group holds systemd');
  everyoneAlive();
});

test('120 numbers, 100 of them protected: all 100 stay, the 20 own are not named, one sentence names ten and counts the rest', () => {
  const protectedOnes = Array.from({ length: 100 }, () => sleeper(otherPath));
  const mine = Array.from({ length: 20 }, () => sleeper(ownPath));
  const answer = run([...mine.slice(0, 10), ...protectedOnes, ...mine.slice(10)]);
  expect(answer.refused).toEqual(protectedOnes.map(String));
  expect(answer.sentence).toContain('left 100 alone');
  expect(answer.sentence).toContain('and 90 more');
  expect(answer.sentence.split(`(ferret ${OTHER_ID})`).length - 1).toBe(10);
  everyoneAlive();
});

test('it sends nothing, whatever it is given', () => {
  const procs = [sleeper(otherPath), sleeper(ownPath), made([systemdCopy, '-c', 'sleep 60 & wait'])];
  run(procs);
  run(procs.map(p => `-${String(p)}`));
  everyoneAlive();
});
