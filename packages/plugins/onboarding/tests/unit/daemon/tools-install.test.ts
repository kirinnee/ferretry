import { describe, expect, test } from 'bun:test';
import type { TunnelProgramView } from '@ferretry/plugin-connections/contract';
import { addDuration, instantFromEpochMs, minutes, type Instant } from '@ferretry/std';
import { type InstallJob, type ToolId, type ToolsView, ToolsInstallRequestSchema } from '../../../contract/index.ts';
import { type InstallChild, ToolsInstaller, ToolsRefused } from '../../../daemon/lib/tools-install.ts';
import { readTools, type Privilege } from '../../../daemon/lib/tools-read.ts';
import type { HostProbe } from '../../../daemon/lib/host-tools.ts';
import { scriptFor } from '../../../daemon/lib/tool-recipes.ts';

const BY = { kind: 'host' } as const;
const TUNNEL_MISSING: TunnelProgramView = {
  state: 'missing',
  waiting: true,
  release: { version: '9.9.9', url: 'https://github.com/x', sizeMb: 40 },
};

const textStream = (chunks: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });

/** A machine whose set of programs the test changes while the install "runs". */
function machine(initial: Record<string, string>) {
  const programs = { ...initial };
  const probe: HostProbe = {
    platform: 'linux',
    which: async name => programs[name],
    cloudflared: async () => 'absent',
    isDirectory: async () => false,
    home: () => '/home/sam',
    commandLineTools: async () => 'installed',
  };
  return { programs, probe };
}

interface Run {
  readonly program: string;
  readonly args: readonly string[];
  /** A COPY of what the child was given on stdin, taken at the start (the installer wipes its own buffer later). */
  readonly stdin: string | undefined;
  /** The buffer itself, to see that it is overwritten once sudo has read it. */
  readonly buffer: Uint8Array | undefined;
}

function setup(options: {
  readonly programs?: Record<string, string>;
  readonly privilege?: Privilege;
  /** What the child prints, and what it "installs" when each marker passes. */
  readonly script: (programs: Record<string, string>) => string[];
  readonly exit?: number | null;
  /** What the child says on stderr. */
  readonly stderr?: string;
  readonly now?: () => Instant;
  /** A pipe that breaks in the middle (stdout / stderr), a start that throws, an audit that cannot be written, a machine that stops answering after the press. */
  readonly brokenStdout?: boolean;
  readonly brokenStderr?: boolean;
  readonly startThrows?: boolean;
  readonly auditThrows?: boolean;
  readonly readFailsAfterPress?: boolean;
  /** Connections says the tunnel's program is missing, and this is what its install answers. */
  readonly load?: () => Promise<{ installed: true } | { installed: false; sentence: string } | undefined>;
}) {
  const box = machine({ 'apt-get': '/usr/bin/apt-get', ...options.programs });
  const runs: Run[] = [];
  const audits: unknown[] = [];
  const privilege = async () => options.privilege ?? 'free';
  let reads = 0;
  const broken = (): ReadableStream<Uint8Array> =>
    new ReadableStream({
      pull() {
        throw new Error('the pipe broke');
      },
    });
  const installer = new ToolsInstaller({
    now: options.now ?? (() => instantFromEpochMs(1_800_000_000_000)),
    start: (program, args, stdin): InstallChild => {
      if (options.startThrows === true) throw new Error('could not start');
      runs.push({
        program,
        args,
        stdin: stdin === undefined ? undefined : new TextDecoder().decode(stdin),
        buffer: stdin,
      });
      return {
        stdout: options.brokenStdout === true ? broken() : textStream(options.script(box.programs)),
        stderr:
          options.brokenStderr === true
            ? broken()
            : textStream([options.stderr ?? 'E: noise a package manager prints\n']),
        exited: Promise.resolve(options.exit ?? 0),
      };
    },
    read: async (): Promise<ToolsView> => {
      reads += 1;
      if (options.readFailsAfterPress === true && reads > 1) throw new Error('the machine did not answer');
      return await readTools({
        probe: box.probe,
        privilege,
        fonts: async () => 'present',
        ...(options.load === undefined ? {} : { tunnel: async () => TUNNEL_MISSING }),
      });
    },
    ...(options.load === undefined ? {} : { load: options.load }),
    privilege,
    audit: async entry => {
      if (options.auditThrows === true) throw new Error('the log cannot be written');
      audits.push(entry);
    },
  });
  return { installer, runs, audits, box };
}

const finished = async (installer: ToolsInstaller, first: InstallJob): Promise<InstallJob> => {
  for (let i = 0; i < 200 && installer.current()?.state !== 'finished'; i += 1)
    await new Promise(r => setTimeout(r, 5));
  return installer.current() ?? first;
};

const states = (job: InstallJob) => Object.fromEntries(job.tools.map(tool => [tool.id, tool.state]));

describe('the install job', () => {
  test('one child runs the fixed script for the ticked tools (sudo -n where sudo asks nothing); "here" only after the machine is read again', async () => {
    const { installer, runs, audits } = setup({
      script: programs => {
        programs.tmux = '/usr/bin/tmux';
        programs.git = '/usr/bin/git';
        return ['@@begin\n', '@@start tmux\n', '@@ok tmux\n', '@@start git\n', '@@ok git\n', '@@end\n'];
      },
    });
    const first = await installer.start(['git', 'tmux'], BY);
    const job = await finished(installer, first);
    expect(states(job)).toEqual({ tmux: 'here', git: 'here' });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.program).toBe('/usr/bin/sudo');
    expect(runs[0]?.args.slice(0, 5)).toEqual(['-n', '-k', '--', '/bin/sh', '-c']);
    expect(runs[0]?.args[5]).toBe(scriptFor('apt', ['tmux', 'git']) ?? 'NOT-A-SCRIPT');
    expect(JSON.stringify(audits)).toContain('"tools":"tmux,git"');
  });

  test('another install holds the computer: every tool says so, not "stopped before it got to this one"', async () => {
    const { installer } = setup({ script: () => ['@@begin\n', '@@busy\n', '@@end\n'] });
    const job = await finished(installer, await installer.start(['chrome', 'git'], BY));
    expect(job.tools.map(tool => tool.why)).toEqual([
      'Another install is running on this computer. Nothing was changed.',
      'Another install is running on this computer. Nothing was changed.',
    ]);
  });

  test('already root: the script runs by itself, no sudo', async () => {
    const { installer, runs } = setup({ privilege: 'root', script: () => ['@@begin\n', '@@end\n'] });
    await finished(installer, await installer.start(['tmux'], BY));
    expect(runs[0]?.program).toBe('/bin/sh');
    expect(runs[0]?.args[0]).toBe('-c');
  });

  test('a marker says ok but the machine does not have the tool: it did not work, with the line for the own terminal', async () => {
    const { installer } = setup({ script: () => ['@@begin\n', '@@start chrome\n', '@@ok chrome\n', '@@end\n'] });
    const job = await finished(installer, await installer.start(['chrome'], BY));
    expect(states(job)).toEqual({ chrome: 'failed' });
    // the machine does not say why, so the row does not either: it only has the line for the own terminal
    expect(job.tools[0]?.why).toContain('still not on the computer');
    expect(job.tools[0]?.byHand).toContain('google-chrome-stable');
  });

  test('a marker says failed but the machine has it afterwards: here (the reading decides, never the exit or a marker)', async () => {
    const { installer } = setup({
      script: programs => {
        programs.git = '/usr/bin/git';
        return ['@@begin\n', '@@start git\n', '@@failed git\n', '@@end\n'];
      },
      exit: 1,
    });
    expect(states(await finished(installer, await installer.start(['git'], BY)))).toEqual({ git: 'here' });
  });

  test('each tool on its own: one that fails does not stop the others, and the exit code says nothing', async () => {
    const { installer } = setup({
      script: programs => {
        programs.tmux = '/usr/bin/tmux';
        return ['@@begin\n', '@@start tmux\n', '@@ok tmux\n', '@@start chrome\n', '@@failed chrome\n', '@@end\n'];
      },
      exit: 0,
    });
    const job = await finished(installer, await installer.start(['tmux', 'chrome'], BY));
    expect(states(job)).toEqual({ tmux: 'here', chrome: 'failed' });
  });

  test('no @@begin: sudo said no, nothing ran, every ticked tool says so with its line', async () => {
    const { installer } = setup({ script: () => [], exit: 1 });
    const job = await finished(installer, await installer.start(['tmux', 'git'], BY));
    expect(states(job)).toEqual({ tmux: 'failed', git: 'failed' });
    expect(job.tools[0]?.why).toContain('Nothing was changed');
    expect(job.tools[0]?.byHand).toBe('sudo apt-get install -y tmux');
  });

  test('a child that stops after the first tool: the others say the install stopped before them', async () => {
    const { installer } = setup({
      script: programs => {
        programs.tmux = '/usr/bin/tmux';
        return ['@@begin\n', '@@start tmux\n', '@@ok tmux\n'];
      },
      exit: 9,
    });
    const job = await finished(installer, await installer.start(['tmux', 'git'], BY));
    expect(states(job)).toEqual({ tmux: 'here', git: 'failed' });
    expect(job.tools[1]?.why).toContain('stopped before');
  });

  test('where sudo would ask for a password nothing is started: the tool gets its line', async () => {
    const { installer, runs } = setup({ privilege: 'asks', script: () => ['@@begin\n'] });
    const job = await installer.start(['tmux'], BY);
    expect(job.state).toBe('finished');
    expect(runs).toEqual([]);
    expect(job.tools[0]).toMatchObject({ id: 'tmux', state: 'failed', byHand: 'sudo apt-get install -y tmux' });
    expect(job.tools[0]?.why).toContain('password');
  });

  describe('the password part: one sudo for the whole press', () => {
    const PASSWORD = 'MARKER-pw 9\u00e9 ';
    const wrong = 'Sorry, try again.\nsudo: 1 incorrect password attempt\n';

    test('sudo asks: ONE sudo -k -S -p "" starts, the password is its whole stdin (one line, never trimmed) and nothing else of it exists', async () => {
      const { installer, runs, audits } = setup({
        privilege: 'asks',
        script: programs => {
          programs.tmux = '/usr/bin/tmux';
          return ['@@begin\n', '@@start tmux\n', '@@ok tmux\n', '@@end\n'];
        },
      });
      const first = await installer.start(['tmux'], BY, PASSWORD);
      const job = await finished(installer, first);
      expect(states(job)).toEqual({ tmux: 'here' });
      expect(runs).toHaveLength(1);
      expect(runs[0]?.program).toBe('/usr/bin/sudo');
      expect(runs[0]?.args.slice(0, 8)).toEqual([
        '-k',
        '-S',
        '-p',
        '',
        '--',
        '/bin/sh',
        '-c',
        scriptFor('apt', ['tmux']) ?? 'NOT-A-SCRIPT',
      ]);
      expect(runs[0]?.stdin).toBe(`${PASSWORD}\n`);
      // after the child began (sudo has read it) the buffer is overwritten
      expect(runs[0]?.buffer?.every(byte => byte === 0)).toBe(true);
      // the marker password is nowhere else: not an argument, not the answer, not the security log
      for (const where of [
        JSON.stringify(runs[0]?.args),
        JSON.stringify(job),
        JSON.stringify(first),
        JSON.stringify(audits),
      ])
        expect(where).not.toContain('MARKER-pw');
    });

    test('sudo asks nothing (free) or we are root: a password that came anyway is NOT given to the child', async () => {
      for (const privilege of ['free', 'root'] as const) {
        const { installer, runs } = setup({ privilege, script: () => ['@@begin\n', '@@end\n'] });
        await finished(installer, await installer.start(['tmux'], BY, PASSWORD));
        expect(runs[0]?.stdin).toBeUndefined();
        expect(JSON.stringify(runs[0]?.args)).not.toContain('MARKER-pw');
      }
    });

    test('sudo asks and no password came: nothing starts, the line for the own terminal, as before', async () => {
      const { installer, runs } = setup({ privilege: 'asks', script: () => ['@@begin\n'] });
      const job = await installer.start(['tmux'], BY);
      expect(runs).toEqual([]);
      expect(job.tools[0]?.byHand).toBe('sudo apt-get install -y tmux');
    });

    test('a wrong password: said plainly, nothing changed, tries left counted; the right one after resets the count', async () => {
      const { installer } = setup({ privilege: 'asks', script: () => [], stderr: wrong, exit: 1 });
      const job = await finished(installer, await installer.start(['tmux'], BY, 'nope'));
      expect(job.refused).toBe('wrong-password');
      expect(job.triesLeft).toBe(2);
      expect(job.tools[0]?.why).toBe('That password was not accepted. Nothing was changed.');
      expect(job.tools[0]?.byHand).toBe('sudo apt-get install -y tmux');
    });

    test('three wrong ones, then fifteen minutes of pause kept in the daemon; after them it asks again', async () => {
      const at = { now: 1_800_000_000_000 };
      const { installer, runs } = setup({
        privilege: 'asks',
        script: () => [],
        stderr: wrong,
        exit: 1,
        now: () => instantFromEpochMs(at.now),
      });
      for (let i = 0; i < 3; i += 1) await finished(installer, await installer.start(['tmux'], BY, 'nope'));
      expect(installer.current()?.refused).toBe('paused');
      expect(installer.pausedUntil()).toBe(addDuration(instantFromEpochMs(at.now), minutes(15)));
      expect(runs).toHaveLength(3);
      await expect(installer.start(['tmux'], BY, 'right')).rejects.toBeInstanceOf(ToolsRefused);
      expect(runs).toHaveLength(3);
      at.now += 14 * 60_000;
      await expect(installer.start(['tmux'], BY, 'right')).rejects.toBeInstanceOf(ToolsRefused);
      at.now += 2 * 60_000;
      expect(installer.pausedUntil()).toBeUndefined();
      await finished(installer, await installer.start(['tmux'], BY, 'right'));
      expect(runs).toHaveLength(4);
    });

    test('the other sudo (Ubuntu 26.04, sudo-rs) says its own words for a wrong password: counted all the same', async () => {
      for (const said of [
        'sudo: Authentication failed, try again.\nsudo: Authentication required but not attempted\n',
        'sudo: 3 incorrect authentication attempts\n',
        'sudo: 1 incorrect authentication attempt\n',
      ]) {
        const { installer } = setup({ privilege: 'asks', script: () => [], stderr: said, exit: 1 });
        const job = await finished(installer, await installer.start(['tmux'], BY, 'nope'));
        expect(job.refused).toBe('wrong-password');
        expect(job.triesLeft).toBe(2);
      }
    });

    test('not in the list of sudo users (either sudo): never counted, no pause', async () => {
      for (const said of ["sudo: I'm sorry kim. I'm afraid I can't do that\n", 'kim is not in the sudoers file.\n']) {
        const { installer } = setup({ privilege: 'asks', script: () => [], stderr: said, exit: 1 });
        for (let i = 0; i < 4; i += 1) await finished(installer, await installer.start(['tmux'], BY, 'x'));
        expect(installer.current()?.refused).toBeUndefined();
        expect(installer.pausedUntil()).toBeUndefined();
      }
    });

    test('a password is ONE line: a line break, a carriage return or a NUL in it is refused by the request itself, with no value in the sentence', () => {
      for (const bad of ['a\nb', 'a\r\nb', 'a\0b', '\nsecond-guess']) {
        const parsed = ToolsInstallRequestSchema.safeParse({ tools: ['tmux'], password: bad });
        expect(parsed.success).toBe(false);
        expect(JSON.stringify(parsed.error?.issues)).not.toContain('second-guess');
      }
      expect(ToolsInstallRequestSchema.safeParse({ tools: ['tmux'], password: ' spaced pass ' }).success).toBe(true);
    });

    test('words we do not know count as a guess (a count that skipped them would give unlimited tries); only the known non-guesses do not', async () => {
      for (const said of ['sudo: something new and unheard of\n', '']) {
        const { installer } = setup({ privilege: 'asks', script: () => [], stderr: said, exit: 1 });
        const job = await finished(installer, await installer.start(['tmux'], BY, 'x'));
        expect(job.refused).toBe('wrong-password');
        expect(job.tools[0]?.why).toContain('That password was not accepted');
      }
      const { installer } = setup({
        privilege: 'asks',
        script: () => [],
        stderr: 'kim is not allowed to run sudo on box.\n',
        exit: 1,
      });
      expect((await finished(installer, await installer.start(['tmux'], BY, 'x'))).refused).toBeUndefined();
    });

    test('sudo said no for another reason (not in the sudoers file): no "wrong password", no count, only the line', async () => {
      const { installer } = setup({
        privilege: 'asks',
        script: () => [],
        stderr: 'sam is not in the sudoers file.  This incident will be reported.\n',
        exit: 1,
      });
      const job = await finished(installer, await installer.start(['tmux'], BY, 'whatever'));
      expect(job.refused).toBeUndefined();
      expect(job.tools[0]?.why).toContain('did not let the install start');
      expect(job.tools[0]?.byHand).toBe('sudo apt-get install -y tmux');
    });
  });

  describe('a broken world never stops an install and never lies', () => {
    test('a stderr pipe that breaks ends that reading only; the machine is read again and decides', async () => {
      const { installer } = setup({
        brokenStderr: true,
        script: programs => {
          programs.tmux = '/usr/bin/tmux';
          return ['@@begin\n', '@@ok tmux\n'];
        },
      });
      const job = await finished(installer, await installer.start(['tmux'], BY));
      expect(states(job)).toEqual({ tmux: 'here' });
    });

    test('a stdout pipe that breaks: the install is judged by looking at the machine, and the tool that is not there did not install', async () => {
      const { installer } = setup({ brokenStdout: true, script: () => [] });
      const job = await finished(installer, await installer.start(['tmux'], BY));
      expect(states(job)).toEqual({ tmux: 'failed' });
    });

    test('a child that cannot start: every tool is looked at again and says it did not get the install', async () => {
      const { installer } = setup({ startThrows: true, script: () => [] });
      const job = await finished(installer, await installer.start(['tmux'], BY));
      expect(states(job)).toEqual({ tmux: 'failed' });
      expect(job.tools[0]?.byHand).toBe('sudo apt-get install -y tmux');
    });

    test('a machine that stops answering after the press: it says it could not tell, with the line', async () => {
      const { installer } = setup({
        readFailsAfterPress: true,
        script: () => ['@@begin\n', '@@start tmux\n', '@@ok tmux\n'],
      });
      const job = await finished(installer, await installer.start(['tmux'], BY));
      expect(states(job)).toEqual({ tmux: 'failed' });
      expect(job.tools[0]?.why).toBe('Ferretry could not tell whether it is here.');
    });

    test('a security log that cannot be written never stops the install', async () => {
      const { installer } = setup({
        auditThrows: true,
        script: programs => {
          programs.tmux = '/usr/bin/tmux';
          return ['@@begin\n', '@@ok tmux\n', '@@end\n'];
        },
      });
      const job = await finished(installer, await installer.start(['tmux'], BY));
      expect(states(job)).toEqual({ tmux: 'here' });
    });
  });

  test('a tool already here is not installed again, and a press for only present tools starts no child', async () => {
    const { installer, runs } = setup({ programs: { tmux: '/usr/bin/tmux' }, script: () => [] });
    const job = await installer.start(['tmux'], BY);
    expect(states(job)).toEqual({ tmux: 'here' });
    expect(job.state).toBe('finished');
    expect(runs).toEqual([]);
  });

  test('two presses at once make one job', async () => {
    const { installer, runs } = setup({ script: () => ['@@begin\n', '@@end\n'] });
    const [a, b] = await Promise.all([installer.start(['tmux'], BY), installer.start(['tmux', 'git'], BY)]);
    expect(b.id).toBe(a.id);
    expect(runs).toHaveLength(1);
  });

  test('a press while a job runs answers the running job; after it finished a new press is a new job', async () => {
    const { installer } = setup({ script: () => ['@@begin\n', '@@end\n'] });
    const first = await installer.start(['tmux'], BY);
    expect((await installer.start(['git'], BY)).id).toBe(first.id);
    await finished(installer, first);
    const second = await installer.start(['tmux'], BY);
    expect(second.id).not.toBe(first.id);
  });

  test('a tool the computer does not offer is refused in one sentence before anything starts', async () => {
    const { installer, runs } = setup({ script: () => [] });
    await expect(installer.start([] as unknown as ToolId[], BY)).rejects.toBeInstanceOf(ToolsRefused);
    expect(runs).toEqual([]);
  });
});

describe('the tunnel program: Ferretry loads it itself', () => {
  test('alone: no child, no sudo, no password, whatever way the page names; "here" comes from its owner', async () => {
    let loads = 0;
    const { installer, runs, audits } = setup({
      privilege: 'asks',
      script: () => [],
      load: async () => {
        loads += 1;
        return { installed: true };
      },
    });
    const job = await finished(installer, await installer.start(['cloudflared'], BY, undefined, 'nix'));
    expect(states(job)).toEqual({ cloudflared: 'here' });
    expect(runs).toEqual([]);
    expect(loads).toBe(1);
    expect(JSON.stringify(audits)).toContain('"here":"cloudflared"');
  });

  test('a failure says its owner’s one sentence, and a throw or an owner that is off never leaves it "installing"', async () => {
    const run = async (load: NonNullable<Parameters<typeof setup>[0]['load']>) => {
      const { installer } = setup({ script: () => [], load });
      return (await finished(installer, await installer.start(['cloudflared'], BY))).tools[0];
    };
    expect(await run(async () => ({ installed: false, sentence: 'It was not the file we expect.' }))).toEqual({
      id: 'cloudflared',
      state: 'failed',
      why: 'It was not the file we expect.',
    });
    expect((await run(async () => undefined))?.state).toBe('failed');
    expect((await run(async () => await Promise.reject(new Error('x'))))?.state).toBe('failed');
  });

  test('another install on this computer holds back the others, not this one', async () => {
    const { installer } = setup({ script: () => ['@@busy\n'], load: async () => ({ installed: true }) });
    const job = await finished(installer, await installer.start(['tmux', 'cloudflared'], BY));
    expect(states(job)).toEqual({ tmux: 'failed', cloudflared: 'here' });
  });

  test('a refused password says "Nothing was changed", so this one is not loaded either', async () => {
    let loads = 0;
    const { installer } = setup({
      privilege: 'asks',
      script: () => [],
      load: async () => {
        loads += 1;
        return { installed: true };
      },
    });
    const job = await finished(installer, await installer.start(['tmux', 'cloudflared'], BY, 'not-it'));
    expect(job.refused).toBe('wrong-password');
    expect(states(job)).toEqual({ tmux: 'failed', cloudflared: 'failed' });
    expect(loads).toBe(0);
  });
});
