import { describe, expect, test } from 'bun:test';
import type { InstallJob, ToolId, ToolsView } from '../../../contract/index.ts';
import { type InstallChild, ToolsInstaller, ToolsRefused } from '../../../daemon/lib/tools-install.ts';
import { readTools, type Privilege } from '../../../daemon/lib/tools-read.ts';
import type { HostProbe } from '../../../daemon/lib/host-tools.ts';
import { scriptFor } from '../../../daemon/lib/tool-recipes.ts';

const BY = { kind: 'host' } as const;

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
}

function setup(options: {
  readonly programs?: Record<string, string>;
  readonly privilege?: Privilege;
  /** What the child prints, and what it "installs" when each marker passes. */
  readonly script: (programs: Record<string, string>) => string[];
  readonly exit?: number | null;
  /** A pipe that breaks in the middle (stdout / stderr), a start that throws, an audit that cannot be written, a machine that stops answering after the press. */
  readonly brokenStdout?: boolean;
  readonly brokenStderr?: boolean;
  readonly startThrows?: boolean;
  readonly auditThrows?: boolean;
  readonly readFailsAfterPress?: boolean;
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
    start: (program, args): InstallChild => {
      if (options.startThrows === true) throw new Error('could not start');
      runs.push({ program, args });
      return {
        stdout: options.brokenStdout === true ? broken() : textStream(options.script(box.programs)),
        stderr: options.brokenStderr === true ? broken() : textStream(['E: noise a package manager prints\n']),
        exited: Promise.resolve(options.exit ?? 0),
      };
    },
    read: async (): Promise<ToolsView> => {
      reads += 1;
      if (options.readFailsAfterPress === true && reads > 1) throw new Error('the machine did not answer');
      return await readTools({ probe: box.probe, privilege, fonts: async () => 'present' });
    },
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
    expect(runs[0]?.program).toBe('sudo');
    expect(runs[0]?.args.slice(0, 5)).toEqual(['-n', '-k', '--', '/bin/sh', '-c']);
    expect(runs[0]?.args[5]).toBe(scriptFor('apt', ['tmux', 'git']) ?? 'NOT-A-SCRIPT');
    expect(JSON.stringify(audits)).toContain('"tools":"tmux,git"');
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
    expect(job.tools[0]?.why).toBeUndefined();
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
