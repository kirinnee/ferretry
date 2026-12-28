/**
 * A launch file and a publish at the same moment, with everything real but the tool: the launch files a publish wrote, run by the
 * system's shell; this computer's own list of programs; the catalogue and its provisioner over a temp folder. The tool is a script that
 * says which settings it finds and stays open; `fy` is a script that hands the question to this test, which asks the catalogue. Every
 * word is made up. The moments that are too short to meet by chance are held open, so each order is walked and none is hoped for.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fakeLoginChanges, fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { hostProcessTable } from '../../../../core/kernel/host/adapters/process-table.ts';
import { processesPortFor } from '../../../../core/kernel/host/processes.ts';
import { ownFolderSpellings } from '../../../../core/kernel/host/roots.ts';
import { openWindows } from '../../daemon/adapters/open-windows.ts';
import { unavailableSharedHistory } from '../../daemon/adapters/shared-history-unavailable.ts';
import { parseRuntimeIds } from '../../daemon/lib/account/ids.ts';
import { type AccountModelDocument, parseAccountModel } from '../../daemon/lib/account/schema.ts';
import { unavailableCatalogDeps } from '../../daemon/lib/service/assembly.ts';
import { FleetCatalogService } from '../../daemon/lib/service/catalog-service.ts';
import type { WindowsAt } from '../../daemon/lib/service/windows.ts';
import { REAL_KITS } from '../support/real-kits.ts';
import { cleanupWorlds, fleetWorld } from '../unit/support/fleet-world.ts';

const children: ReturnType<typeof Bun.spawn>[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await cleanupWorlds();
});

const ONE = 'https://one.example';
const TWO = 'https://two.example';
const pair = (place: string) => ({ env: { ANTHROPIC_BASE_URL: place, ANTHROPIC_AUTH_TOKEN: 'made-up' } });
const linux = process.platform === 'linux';

const until = async <T>(what: string, ask: () => Promise<T | undefined | false>): Promise<T> => {
  const end = Date.now() + 20_000;
  for (;;) {
    const found = await ask();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await Bun.sleep(15);
  }
};
const there = async (file: string) =>
  await stat(file).then(
    () => true,
    () => false,
  );

/** The address a settings file names, for either tool. */
const placeIn = (text: string): string | undefined =>
  /(?:"ANTHROPIC_BASE_URL":\s*|openai_base_url = )"([^"]+)"/u.exec(text)?.[1];

const TOOLS = {
  claude: { home: 'CLAUDE_CONFIG_DIR', settings: 'settings.json', model: 'claude-opus-5-5' },
  codex: { home: 'CODEX_HOME', settings: 'config.toml', model: 'gpt-6.1-sol' },
} as const;

async function computer(
  settings: Record<string, unknown>,
  kinds: Record<string, string> = { mine: 'account' },
  harness: keyof typeof TOOLS = 'claude',
) {
  const tool = TOOLS[harness];
  const world = await fleetWorld();
  const [bin, asks] = [path.join(world.parent, 'tools'), path.join(world.parent, 'asks')];
  const gate = (name: string) => path.join(world.parent, `gate-${name}`);
  const log = path.join(world.parent, 'tool.log');
  await mkdir(bin);
  await mkdir(asks);
  await mkdir(path.join(world.fleet, 'assets'), { recursive: true });
  const script = async (file: string, text: string) => {
    await writeFile(file, `#!/bin/sh\n${text}\n`);
    await chmod(file, 0o755);
  };
  // The tool: what it reads at its start, on one line, then a window that stays open until its number is allowed to end.
  const claude = path.join(bin, harness);
  await script(
    claude,
    `printf '%s|%s|%s\\n' "$$" "\${FY_LAUNCH_HOME:-}\${FY_LAUNCH_SETTLED:-}" "$(tr -d '\\n' < "$${tool.home}/${tool.settings}")" >> '${log}'
while [ ! -e '${asks}'/end-$$ ]; do sleep 0.05; done`,
  );
  const fy = path.join(bin, 'fy');
  await script(
    fy,
    `[ "$1 $2" = 'runtime settle' ] || exit 0
printf '%s|%s|%s' "$3" "$5" "\${${tool.home}:-none}\${FY_LAUNCH_HOME:-}" > '${asks}'/new-$5 && mv '${asks}'/new-$5 '${asks}'/ask-$5
while [ ! -e '${asks}'/answer-$5 ]; do sleep 0.02; done
read -r code < '${asks}'/answer-$5; tail -n +2 '${asks}'/answer-$5 >&2; rm '${asks}'/answer-$5; exit "$code"`,
  );
  const state = { settings, kinds, address: undefined as string | undefined, starting: false, broken: '' };
  const fleetRoot = world.roots.root('fleet');
  const uid = process.getuid?.() ?? 0;
  const windows = openWindows(
    {
      fleet: fleetRoot,
      processes: processesPortFor(
        'runtimes',
        { environment: [tool.home] },
        ownFolderSpellings,
        hostProcessTable({ platform: process.platform, uid, self: process.pid, parent: process.ppid }),
      ),
      homesDirectory: () => path.join(world.fleet, 'homes'),
      sleep: async (ms: number) => await Bun.sleep(ms),
    } as never,
    () => REAL_KITS,
    () => [harness],
  );
  /** Held open between a publish's look and its write. */
  const looked: WindowsAt[] = [];
  const provisioner = world.provisioner({
    sharedHistory: unavailableSharedHistory,
    windows: {
      look: async at => {
        const found = await windows.look(at);
        looked.push(found);
        await until('the publish may go on', async () => !(await there(gate('publish'))));
        return found;
      },
    },
  });
  const manifestPath = path.join(world.fleet, 'manifest.json');
  const text = async (file: string) => await readFile(file, 'utf8').catch(() => undefined);
  const logins = fakeLogins([sampleLogin('mine')]);
  const changes = fakeLoginChanges();
  const service = new FleetCatalogService({
    ...unavailableCatalogDeps(Date.now, logins, changes),
    toolSilent: () => (state.starting ? 'unasked' : undefined),
    document: async () => ({
      format: 'present',
      model: parseAccountModel({
        version: 1,
        credentials: {
          mine: {
            harness,
            store: 'host',
            ...(state.address === undefined ? {} : { address: state.address }),
          },
        },
        components: {
          settings: { own: { harness, document: state.settings } },
          modelSets: { models: { models: [tool.model], default: tool.model } },
        },
        profiles: { default: { layers: ['settings/own', 'modelSets/models'] } },
        runtimes: { work: { credential: 'mine', profile: 'default' } },
      } as unknown as AccountModelDocument),
      revision: 'rev',
      unreadable: [],
      stoodInLogins: [],
      documents: () => [],
    }),
    documentRevision: async () => 'absent',
    readAsset: async () => undefined,
    ids: async () => {
      const found = await text(path.join(world.fleet, 'ids.json'));
      return found === undefined ? undefined : parseRuntimeIds(JSON.parse(found));
    },
    publishedManifest: async () => {
      const found = await text(manifestPath);
      return found === undefined ? undefined : JSON.parse(found);
    },
    wrappersCurrent: async () => false,
    layout: {
      stateHome: world.home,
      userHome: world.person,
      fleetDirectory: world.fleet,
      binDirectory: path.join(world.fleet, 'bin'),
      homesDirectory: path.join(world.fleet, 'homes'),
      assetsDirectory: path.join(world.fleet, 'assets'),
      manifestPath,
      defaultHomeDirectories: [path.join(world.person, '.claude'), path.join(world.person, '.codex')],
    },
    kits: () => REAL_KITS,
    hostCodexHome: path.join(world.person, '.codex'),
    locate: (asked: string) => (asked === harness ? claude : undefined),
    claudeStatusline: () => "'fy' statusline",
    fyCommand: fy,
    signInKinds: async () => {
      if (state.broken === 'sign-ins') throw new Error('made up');
      return state.kinds as never;
    },
    windows: {
      ...windows,
      settled: async (at: Parameters<typeof windows.settled>[0]) => {
        if (state.broken === 'windows') throw new Error('made up');
        return await windows.settled(at);
      },
    },
    provisioner,
  } as never);
  const publish = async () => await service.publishFromFiles();
  await publish();
  const [home] = (await readdir(path.join(world.fleet, 'homes'))).map(name => path.join(world.fleet, 'homes', name));
  const file = path.join(home as string, tool.settings);
  const wrapper = path.join(world.fleet, 'bin', 'work');

  /** Answers the launch files that ask, as the daemon does: at once and side by side. */
  let answering = true;
  let over = false;
  const asked: string[] = [];
  const answer = async () => {
    const begun = new Set<string>();
    while (!over) {
      for (const name of answering ? await readdir(asks).catch(() => []) : []) {
        if (!name.startsWith('ask-') || begun.has(name)) continue;
        begun.add(name);
        const [runtime = '', pid = '', carried = ''] = (await readFile(path.join(asks, name), 'utf8')).split('|');
        await rm(path.join(asks, name));
        asked.push(carried);
        const thrown = (error: unknown) => ({ outcome: 'refused' as const, reason: String(error) });
        void service
          .settle(runtime, Number(pid))
          .then(undefined, thrown)
          .then(async settled => {
            const code = { settled: 0, changed: 3, refused: 4 }[settled.outcome];
            const words = settled.outcome === 'refused' ? settled.reason : '';
            await writeFile(path.join(asks, `answer-${pid}.new`), `${code}\n${words}\n`);
            await rename(path.join(asks, `answer-${pid}.new`), path.join(asks, `answer-${pid}`));
            begun.delete(name);
          });
      }
      await Bun.sleep(15);
    }
  };
  void answer();
  stops.push(() => {
    over = true;
  });

  const spawn = (cmd: readonly string[], env: Record<string, string> | 'none' = {}) => {
    const child = Bun.spawn([...cmd], {
      env: env === 'none' ? {} : { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: world.person, ...env },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    children.push(child);
    return child;
  };
  const opened = async () =>
    ((await text(log)) ?? '').split('\n').flatMap(line => {
      const [pid = '', carried = '', found = ''] = line.split('|');
      return pid === '' ? [] : [{ pid: Number(pid), carried, place: placeIn(found) }];
    });
  return {
    state,
    service,
    publish,
    looked,
    asked,
    home: home as string,
    file,
    mark: path.join(home as string, '.fy', 'settle-first'),
    wrapper,
    claude,
    gate,
    spawn,
    /** Starts the launch file; its window by number, or why there is none. */
    start: () => {
      const child = spawn([wrapper]);
      return {
        pid: child.pid,
        window: async () =>
          await until('the tool', async () => {
            const found = (await opened()).find(({ pid }) => pid === child.pid);
            if (found === undefined && child.exitCode !== null)
              throw new Error(`it was not started: ${await new Response(child.stderr).text()}`);
            return found;
          }),
        refused: async () => ({ said: (await new Response(child.stderr).text()).trim(), code: await child.exited }),
      };
    },
    opened,
    close: async (pid: number) => {
      await writeFile(path.join(asks, `end-${pid}`), '');
      await until('the window to close', async () => children.find(child => child.pid === pid)?.exitCode === 0);
    },
    silence: () => {
      answering = false;
    },
    place: async () => placeIn(await readFile(file, 'utf8')),
    /** Holds every launch file at one moment: before it looks for the mark, or right after it found none. */
    hold: async (when: 'before the look' | 'after the look') => {
      const wait = `while [ -e '${gate('launch')}' ]; do sleep 0.02; done`;
      const made = await readFile(wrapper, 'utf8');
      const changed =
        when === 'before the look'
          ? made.replace(/^if \[ -e /mu, `${wait}\n$&`)
          : made.replace(/^unset FY_LAUNCH_HOME.*$/mu, `$&\n${wait}`);
      expect(changed).not.toBe(made);
      await writeFile(wrapper, changed);
      await writeFile(gate('launch'), '');
    },
  };
}

describe.skipIf(!linux)('a runtime started by hand while its address changes', () => {
  it('should start with nothing asked when nothing waits, and hand nothing of its own to the tool', async () => {
    const at = await computer(pair(ONE));
    const one = at.start();
    expect(await one.window()).toEqual({ pid: one.pid, carried: '', place: ONE });
    expect(at.asked).toEqual([]);
  });

  it('should leave the file as it is while a window is open, byte for byte, and settle it at the next start', async () => {
    const at = await computer(pair(ONE));
    const one = at.start();
    await one.window();
    const [before, found] = [await readFile(at.file, 'utf8'), await stat(at.file)];
    at.state.settings = { ...pair(TWO), theme: 'dark' };
    await at.publish();
    expect(at.looked.at(-1)).toMatchObject({ now: 'open' });
    expect(await readFile(at.file, 'utf8')).toBe(before);
    expect((await stat(at.file)).ino).toBe(found.ino);
    expect((await stat(at.file)).mtimeMs).toBe(found.mtimeMs);
    expect((await at.service.runtimes()).runtimes[0]?.beside?.waits).toBe(true);

    const { said, code } = await at.start().refused();
    expect(code).toBe(1);
    expect(said).toContain(`Another window of "work" is still open (claude, number ${one.pid}`);
    // The window's home and the sign of the launch file do not go along with the question.
    expect(at.asked).toEqual(['none']);

    await at.close(one.pid);
    const two = at.start();
    expect((await two.window()).place).toBe(TWO);
    expect(await there(at.mark)).toBe(false);
    expect((await at.service.runtimes()).runtimes[0]?.beside?.waits).toBeUndefined();
  });

  it('should see a window that an older launch file started, which left no sign of itself', async () => {
    const at = await computer(pair(ONE));
    const old = at.spawn([at.claude], { CLAUDE_CONFIG_DIR: `${at.home}/` });
    await until('the old window', async () => (await at.opened()).length > 0);
    at.state.settings = pair(TWO);
    await at.publish();
    expect(await at.place()).toBe(ONE);
    await at.close(old.pid);
    expect((await at.start().window()).place).toBe(TWO);
  });

  it('should not wait for what a closed window left behind', async () => {
    const at = await computer(pair(ONE));
    const left = at.spawn(['sleep', '60'], { CLAUDE_CONFIG_DIR: at.home });
    at.state.settings = pair(TWO);
    await at.publish();
    expect(await at.place()).toBe(TWO);
    expect(left.exitCode).toBeNull();
  });

  it('should start beside a tool that was started with no variables at all: it works in no home of ours', async () => {
    const at = await computer(pair(ONE));
    const other = at.spawn([at.claude], 'none');
    at.state.settings = pair(TWO);
    await at.publish();
    expect((await at.start().window()).place).toBe(TWO);
    expect(other.exitCode).toBeNull();
  });

  it('should take no line out under a window: not for an emptied profile, nor for a login that names its address', async () => {
    for (const change of [{ settings: {} }, { address: TWO }]) {
      const at = await computer(pair(ONE));
      const one = at.start();
      await one.window();
      const before = await readFile(at.file, 'utf8');
      Object.assign(at.state, change);
      await at.publish();
      expect(await readFile(at.file, 'utf8')).toBe(before);
      await at.close(one.pid);
      expect((await at.start().window()).place).toBe((change as { address?: string }).address as string);
    }
  });

  it('order 1: the launch file looked and found nothing, then the publish comes: it sees the launch file and waits', async () => {
    const at = await computer(pair(ONE));
    await at.hold('after the look');
    const one = at.start();
    await Bun.sleep(400);
    at.state.settings = pair(TWO);
    await at.publish();
    expect(at.looked.at(-1)).toEqual({ now: 'starting' });
    expect(await at.place()).toBe(ONE);
    await rm(at.gate('launch'));
    expect((await one.window()).place).toBe(ONE);
    expect(await there(at.mark)).toBe(true);
  });

  it('order 2: the publish looked and saw nobody, then a launch file starts: it finds the mark and waits its turn', async () => {
    const at = await computer(pair(ONE));
    at.state.settings = pair(TWO);
    await writeFile(at.gate('publish'), '');
    const looks = at.looked.length;
    const publishing = at.publish();
    await until('the look', async () => at.looked.length > looks);
    expect(at.looked.at(-1)).toEqual({ now: 'none' });
    const one = at.start();
    await until('the question', async () => at.asked.length > 0);
    await Bun.sleep(200);
    expect(await at.opened()).toEqual([]);
    await rm(at.gate('publish'));
    await publishing;
    expect((await one.window()).place).toBe(TWO);
  });

  it('order 3: the launch file has shown itself and not looked yet, the publish waits for it, and it settles the home itself', async () => {
    const at = await computer(pair(ONE));
    await at.hold('before the look');
    const one = at.start();
    await Bun.sleep(400);
    at.state.settings = pair(TWO);
    await at.publish();
    expect(at.looked.at(-1)).toEqual({ now: 'starting' });
    expect(await at.place()).toBe(ONE);
    await rm(at.gate('launch'));
    expect((await one.window()).place).toBe(TWO);
    expect(await there(at.mark)).toBe(false);
  });

  it('order 4: the publish is done before the launch file begins', async () => {
    const at = await computer(pair(ONE));
    at.state.settings = pair(TWO);
    await at.publish();
    expect((await at.start().window()).place).toBe(TWO);
    expect(at.asked).toEqual([]);
  });

  it('should let two starts at the same moment both go when the home has to be settled', async () => {
    const at = await computer(pair(ONE));
    at.state.settings = pair(TWO);
    // An apply that ended between the mark and the write.
    await writeFile(at.mark, '');
    const [one, two] = [at.start(), at.start()];
    expect((await one.window()).place).toBe(TWO);
    expect((await two.window()).place).toBe(TWO);
    expect(await there(at.mark)).toBe(false);
  });

  it('should start nothing while Ferretry does not know the tools yet, and start as soon as it does', async () => {
    const at = await computer(pair(ONE));
    at.state.settings = pair(TWO);
    at.state.starting = true;
    await writeFile(at.mark, '');
    const { said, code } = await at.start().refused();
    expect(code).toBe(1);
    expect(said).toBe('Ferretry is still starting. Try again in a moment.');
    expect(await at.opened()).toEqual([]);
    expect(await at.place()).toBe(ONE);
    at.state.starting = false;
    expect((await at.start().window()).place).toBe(TWO);
  });

  it('should start nothing where the sign-ins cannot be read at all, and say why', async () => {
    const at = await computer(pair(ONE));
    at.state.settings = pair(TWO);
    at.state.broken = 'sign-ins';
    await writeFile(at.mark, '');
    const { said, code } = await at.start().refused();
    expect([said, code]).toEqual(['made up', 1]);
    expect(await at.opened()).toEqual([]);
    expect(await at.place()).toBe(ONE);
  });

  it('should pass an error nobody expected on to who asks, and change nothing', async () => {
    const at = await computer(pair(ONE));
    at.state.settings = pair(TWO);
    at.state.broken = 'windows';
    await expect(at.service.settle('work', process.pid)).rejects.toThrow('made up');
    expect(await at.place()).toBe(ONE);
  });

  it('should start nothing when nobody answers, and say what to do', async () => {
    const at = await computer(pair(ONE));
    await writeFile(at.mark, '');
    await rm(path.join(path.dirname(at.claude), 'fy'));
    const { said, code } = await at.start().refused();
    expect(code).toBe(1);
    expect(said).toContain('work was not started: only Ferretry can say whether this login may go to the address');
    expect(await at.opened()).toEqual([]);
  });

  it('should change nothing on the disk where nobody can tell, and go on where the store can be read again', async () => {
    const at = await computer({ openai_base_url: ONE }, { mine: 'key' }, 'codex');
    expect(await at.place()).toBe(ONE);
    const before = await readFile(at.file, 'utf8');
    at.state.kinds = { mine: 'unclear' };
    await at.publish();
    const { said } = await at.start().refused();
    expect(said).toContain('Ferretry cannot tell what login "mine" is signed in with');
    expect(await readFile(at.file, 'utf8')).toBe(before);
    at.state.kinds = { mine: 'key' };
    const one = at.start();
    expect((await one.window()).place).toBe(ONE);
    await at.close(one.pid);
    // The store has an account now: no publish came between, and the address is gone at the next start.
    at.state.kinds = { mine: 'account' };
    expect((await at.start().window()).place).toBeUndefined();
  });
});
