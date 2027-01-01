import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endMarked, forgetEmpty, whatIsLeft } from '../../agent/commands/child.ts';
import { startTerminal, type TerminalChild } from '../../agent/commands/terminal.ts';
import { until } from '../support/real-worker.ts';

/** LIVE TERMINALS WITH A REAL SHELL: what one is there, and that its end finds what a shell with a person at it starts. */
setDefaultTimeout(30_000);

const alive = (pid: number): boolean => {
  try {
    // A process that ended and that nobody has asked about yet stands there as Z.
    return !/\) Z /u.test(readFileSync(`/proc/${pid}/stat`, 'latin1'));
  } catch {
    return false;
  }
};
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
let round = 0;

/** `reads`: how long the link takes for each piece. */
async function shell(env: Record<string, string> = {}, reads = 0) {
  const home = mkdtempSync(join(tmpdir(), 'fy-terminal-'));
  folders.push(home);
  round += 1;
  const mark = `terminal-row${process.pid}x${round}.f1.1.`;
  const started = await startTerminal(
    { cols: 90, rows: 25, mark: `${mark}one` },
    { PATH: process.env.PATH, FY_TOKEN: 'not-for-there', ...env },
    home,
    '/bin/bash',
  );
  if (!started.ok) throw new Error(started.sentence);
  const { child } = started;
  const shown = { text: '' };
  void (async () => {
    for await (const chunk of child.stdout) {
      shown.text += Buffer.from(chunk).toString();
      if (reads > 0) await Bun.sleep(reads);
    }
  })();
  const type = (line: string): void => child.write(new TextEncoder().encode(`${line}\r`));
  const says = async (what: RegExp): Promise<string> => {
    await until(`${what} in ${shown.text}`, () => what.test(shown.text));
    return what.exec(shown.text)?.[1] ?? '';
  };
  /** Starts something by a file, and gives its number from another one. */
  const runs = async (script: string, how = 'bash'): Promise<number> => {
    writeFileSync(join(home, 'job.sh'), script);
    type(`${how} ${home}/job.sh`);
    await until('the number of the job', () => {
      try {
        return Number(readFileSync(join(home, 'pid'), 'utf8')) > 1;
      } catch {
        return false;
      }
    });
    return Number(readFileSync(join(home, 'pid'), 'utf8'));
  };
  const end = async (terminal: TerminalChild = child): Promise<boolean> => {
    const ending = endMarked(mark, [terminal.group]);
    terminal.hangUp();
    return await ending;
  };
  return { child, end, home, mark, runs, says, shown, type };
}

describe('a live terminal', () => {
  test('is a real one: its size, a new size, its own fixed TERM, and nothing of Ferretry in its environment', async () => {
    const { end, child, says, type } = await shell();
    type('stty size; echo "term=$TERM token=[$FY_TOKEN]"');
    await says(/25 90/u);
    await says(/term=screen-256color token=\[\]/u);
    child.resize(120, 40);
    type('stty size');
    await says(/40 120/u);
    expect(await end()).toBe(true);
    await child.exited;
  });

  test('the keys a terminal acts on itself reach what runs in it, and it stands in a session of its own', async () => {
    const { child, end, says, type } = await shell();
    type('ps -o sid= -p $$ | sed s/^/sid=/; sleep 60');
    expect(Number(await says(/sid= *(\d+)/u))).toBe(child.group);
    await Bun.sleep(300);
    child.write(new TextEncoder().encode('\u0003'));
    type('echo back=$?');
    await says(/back=130/u);
    expect(await end()).toBe(true);
  });

  test('a flood over a slow link: the oldest is left out and said so, the newest comes, and a program on the whole screen draws anew', async () => {
    const { end, home, says, shown, type } = await shell({}, 150);
    writeFileSync(
      join(home, 'draws.sh'),
      'trap "echo drawn-anew" WINCH; yes flood-of-words | head -c 20000000; echo the-last-word; while :; do sleep 0.1; done',
    );
    type(`bash ${home}/draws.sh`);
    await says(/the-last-word/u);
    await says(/drawn-anew/u);
    expect(shown.text).toContain('part of the output was left out');
    expect(shown.text.length).toBeLessThan(10_000_000);
    expect(await end()).toBe(true);
  });

  test('a folder that is not there is refused, and so is a shell', async () => {
    const spec = { cols: 80, rows: 24, mark: 'x' };
    expect(await startTerminal({ ...spec, dir: '/no/such' }, {}, '/tmp', '/bin/bash')).toMatchObject({ ok: false });
    expect(await startTerminal({ ...spec, dir: '/etc/hosts' }, {}, '/tmp', '/bin/bash')).toMatchObject({ ok: false });
    expect(await startTerminal(spec, {}, '/tmp', '/no/such/shell')).toMatchObject({ ok: false });
  });

  test('its own end is told with its code', async () => {
    const { child, type } = await shell();
    type('exit 3');
    expect(await child.exited).toEqual({ code: 3 });
  });
});

describe('the end of a live terminal', () => {
  test('a job in the background has a group of its own and no mark to read: it is ended all the same', async () => {
    const { child, end, runs } = await shell();
    const pid = await runs(
      'echo $$ > "$HOME_OF/pid"; exec env -i sleep 300'.replace('$HOME_OF', '$(dirname "$0")'),
      'bash',
    );
    expect(alive(pid)).toBe(true);
    expect(await end()).toBe(true);
    expect([alive(pid), alive(child.group)]).toEqual([false, false]);
  });

  test('one that opened a session of its own, read no mark and lost its parent is found, for it was seen before', async () => {
    const { child, end, runs } = await shell();
    const pid = await runs(
      'cd "$(dirname "$0")"; env -i setsid bash -c "echo \\$\\$ > pid; exec sleep 300" & sleep 3',
      'bash',
    );
    // The look that is taken every second while it runs.
    const groups = new Set([child.group]);
    forgetEmpty(groups);
    await until('its parent is gone', () =>
      / 1 /u.test(readFileSync(`/proc/${pid}/stat`, 'latin1').split(')').at(-1)?.slice(0, 5) ?? ''),
    );
    expect(whatIsLeft('no-mark', child.group)).toBe('ours');
    expect(await end()).toBe(true);
    expect(alive(pid)).toBe(false);
  });

  test('what does not go at a hang-up nor at the soft signal goes at the hard one', async () => {
    const { end, runs } = await shell();
    const pid = await runs('trap "" HUP TERM; echo $$ > "$(dirname "$0")/pid"; while :; do sleep 0.2; done', 'bash');
    expect(await end()).toBe(true);
    expect(alive(pid)).toBe(false);
  });
});
