import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FERRET_CREDENTIAL_NAMES } from '@ferretry/kernel/contract';
import { type FreshDaemon, startFreshDaemon } from './fresh-daemon.ts';
import { type SlowModel, startSlowModel } from './slow-model.ts';
import { cardOf, inChat, runFiles, stateOf, waitFor } from './stand-in-agy.ts';

/**
 * AN AGENT GOES ON WHILE FERRETRY RESTARTS: the rows every agent spoken to directly must pass with its REAL program before its harness may say
 * `runsOn` (`AcpLaunch`). A real `fyd` on an empty home runs the agent on a made-up model that stops in the middle of its answer; the daemon
 * is stopped, killed or replaced by a second build there, and only then the model says the rest. No account, no key, loopback only.
 *
 * What they prove: the very same process goes on, the model is not asked a second time, the reply stands in the chat once and whole, a
 * command wanted while no daemon was there runs once (after its person's yes, where the agent asks), and the agent's shell still speaks to
 * the new daemon as itself.
 */
const ROOT = path.resolve(import.meta.dir, '../../../../..');
const FY = `#!/bin/sh\nexec ${
  (process.env.CLI_BIN ?? '') !== ''
    ? `"${process.env.CLI_BIN}"`
    : `"${process.execPath}" "${path.join(ROOT, 'packages/cli/bin/fy.ts')}"`
} "$@"\n`;

/** The secret every login here names: made up, and only the made-up model ever sees it. */
export const MADE_UP_KEY = 'GATEWAY_API_KEY';

/** Where a rig's files go, and the made-up model's address. */
interface GoesOnPlace {
  readonly model: string;
  readonly bin: string;
}

export interface GoesOnAgent {
  /** The harness's key; the login, the runtime and the words in the chat carry it too. */
  readonly name: string;
  /** The model a ferret starts on, when the login names none. */
  readonly model?: string;
  /** The login file (`config/logins/<name>.yaml`). */
  readonly login: (place: GoesOnPlace) => string;
  /** The harness's own settings file (`config/harness-<name>.yaml`), when it needs one. */
  readonly settings?: (place: GoesOnPlace) => Promise<string>;
  /** The runtime is put on the harness's own protocol by hand (the built-in agents know no other way). */
  readonly protocol?: boolean;
  /** Whether a shell command waits for a person's yes. */
  readonly asks: boolean;
  /** Its question about a long command keeps its Allow for as long as the card shows the command whole. */
  readonly longCommands?: true;
}

function goesOnRig(agents: readonly GoesOnAgent[], models: readonly string[]) {
  let model: SlowModel | undefined;
  let daemon: FreshDaemon | undefined;
  const runtimes = new Map<string, string>();
  const here = () => {
    if (daemon === undefined || model === undefined) throw new Error('the rig is not up');
    return { daemon, model };
  };
  const post = async (route: string, body: unknown, status = 200) => {
    const answered = await here().daemon.call('POST', route, body);
    expect(answered.status, `${route} ${answered.text}\n${here().daemon.logs().slice(-2000)}`).toBe(status);
    return answered.json;
  };
  /** Writes a settings file and gives it the owner's yes: each file here loosens something, so each one waits for it. */
  const settle = async (file: string, text: string): Promise<void> => {
    await writeFile(path.join(here().daemon.home, 'config', file), text, { mode: 0o600 });
    const read = await waitFor(
      here(),
      `${file} waits for its owner`,
      async () =>
        (await here().daemon.call('GET', '/v1/config/status')).json as {
          pending?: { path: string; etag: string }[];
        },
      status => (status.pending ?? []).some(item => item.path === file),
    );
    for (const item of read.pending ?? []) await post('/v1/config/confirm', { path: item.path, etag: item.etag });
  };
  const up = async (): Promise<void> => {
    model = startSlowModel(models);
    daemon = await startFreshDaemon({
      withoutClaude: true,
      clientBesideDaemon: FY,
      // A home that is there already has Agenda off; with it on, an answer in the chat alone gets one more message, and model calls are counted here.
      seed: async ({ home }) =>
        await writeFile(
          path.join(home, 'home.json'),
          JSON.stringify({ format: 1, createdBy: 'goes-on', createdAt: '2026-01-01T00:00:00.000Z' }),
        ),
    });
    const config = path.join(daemon.home, 'config');
    const place = { model: model.url, bin: daemon.bin };
    await mkdir(path.join(config, 'logins'), { recursive: true });
    await settle('limits.yaml', 'enabled: false\n');
    await post('/v1/secrets', { name: MADE_UP_KEY, value: 'sk-fake-not-a-real-key' });
    for (const agent of agents) {
      if (agent.settings !== undefined) await settle(`harness-${agent.name}.yaml`, await agent.settings(place));
      await settle(`logins/key-${agent.name}.yaml`, agent.login(place));
      const proposal = await post('/v1/runtimes/proposals', {
        change: {
          kind: 'runtime.put',
          name: agent.name,
          credential: `key-${agent.name}`,
          profile: 'plain',
          ...(runtimes.size === 0 ? { createPlainProfile: true } : {}),
          harness: agent.name,
          create: true,
          ...(agent.model === undefined ? {} : { model: agent.model }),
        },
      });
      await post(`/v1/runtimes/proposals/${proposal.id as string}/apply`, {});
      if (agent.protocol === true) {
        const channel = await post('/v1/runtimes/proposals', {
          change: { kind: 'runtime.channel', name: agent.name, channel: 'protocol' },
        });
        await post(`/v1/runtimes/proposals/${channel.id as string}/apply`, {});
      }
      const listed = (await daemon.call('GET', '/v1/runtimes')).json.runtimes as { harness: string; wrapper: string }[];
      const found = listed.find(item => item.harness === agent.name);
      expect(found, JSON.stringify(listed)).toBeDefined();
      runtimes.set(agent.name, (found as { wrapper: string }).wrapper);
    }
  };
  return {
    here,
    post,
    up,
    down: async (): Promise<void> => {
      await daemon?.stop();
      await model?.stop();
    },
    runtimeOf: (name: string): string | undefined => runtimes.get(name),
    /** Who the ferret's agent is, as its run file names it; none: it is not held. */
    agentOf: async (ferret: string): Promise<{ pid: number; start: number } | undefined> => {
      const file = (await runFiles(here())).find(name => name.endsWith(`/${ferret}.json`));
      if (file === undefined) return undefined;
      const run = JSON.parse(await readFile(path.join(here().daemon.home, file), 'utf8')) as {
        pid: number;
        start: number;
      };
      return { pid: run.pid, start: run.start };
    },
    /** The end of the ferret's chat file, for the words of a row that failed. */
    chatOf: async (ferret: string): Promise<string> => {
      let end = '';
      for await (const file of new Bun.Glob(`state/**/acp/**/${ferret}*.jsonl`).scan({ cwd: here().daemon.home }))
        end += `${file}\n${(await readFile(path.join(here().daemon.home, file), 'utf8')).slice(-1500)}`;
      return end;
    },
    /** A second build in a folder of its own: a copy of the daemon with its client beside it, as an update leaves one. */
    secondBuild: async (name: string): Promise<string> => {
      const folder = path.join(here().daemon.root, name);
      await mkdir(folder, { recursive: true });
      await copyFile(process.execPath, path.join(folder, 'fyd'));
      await chmod(path.join(folder, 'fyd'), 0o755);
      await writeFile(path.join(folder, 'fy'), FY, { mode: 0o755 });
      return path.join(folder, 'fyd');
    },
  };
}

/** The rows, for each of `agents`, on one daemon. */
export function goesOn(agents: readonly GoesOnAgent[], models: readonly string[]): void {
  const rig = goesOnRig(agents, models);
  beforeAll(rig.up);
  afterAll(rig.down);

  describe.each([...agents])('a $name ferret whose daemon goes away while it works', ({ name, asks, longCommands }) => {
    let ferret = '';
    let agent: { pid: number; start: number } | undefined;
    const said = (word: string): string => `${word}-${name}-OMEGA`;

    const asked = async (calls: number): Promise<number> =>
      await waitFor(
        rig.here(),
        'the model was asked',
        async () => rig.here().model.asked.length,
        count => count >= calls,
      );
    const idle = async (): Promise<string> =>
      await waitFor(
        rig.here(),
        'the ferret is idle',
        async () => await stateOf(rig.here(), ferret),
        state => state === 'idle',
      );
    /** The answer stands in the chat, once, and the model was asked for it once. */
    const answeredOnce = async (word: string, calls: number): Promise<void> => {
      await waitFor(
        rig.here(),
        'the reply is in the chat',
        async () => ({
          count: await inChat(rig.here(), said(word)),
          state: await stateOf(rig.here(), ferret),
          asked: rig.here().model.asked.length - calls,
          chat: await rig.chatOf(ferret),
        }),
        seen => seen.count >= 1,
      );
      await idle();
      expect(await inChat(rig.here(), said(word))).toBe(1);
      expect(rig.here().model.asked.length).toBe(calls + 1);
    };
    const sends = async (message: string): Promise<void> => {
      await rig.post(`/v1/ferrets/${ferret}/send`, { message });
    };
    const allows = async (requestId: string): Promise<void> => {
      await rig.post(`/v1/ferrets/${ferret}/permission`, { kind: 'choice', requestId, number: 1 });
    };

    it('is stopped in the middle of an answer: the same agent goes on, the reply is there once and whole', async () => {
      const { daemon, model } = rig.here();
      const calls = model.asked.length;
      model.saysInTwo(`ALPHA-${name}-`, 'OMEGA');
      const started = await rig.post(
        '/v1/ferrets',
        { folder: daemon.project, mode: 'auto', prompt: 'Say a long word.', runtime: rig.runtimeOf(name) },
        201,
      );
      ferret = started.id as string;
      await asked(calls + 1);
      agent = await waitFor(
        rig.here(),
        'its run file is there',
        async () => await rig.agentOf(ferret),
        found => found !== undefined,
      );
      await daemon.restart();
      expect(await rig.agentOf(ferret)).toEqual(agent);
      model.release();
      await answeredOnce('ALPHA', calls);
    });

    it('is killed and comes back as a second build: the next message reaches the same agent, answered once', async () => {
      const { daemon, model } = rig.here();
      const calls = model.asked.length;
      model.saysInTwo(`BETA-${name}-`, 'OMEGA');
      await sends('And the next one.');
      await asked(calls + 1);
      await daemon.restart(undefined, { signal: 'SIGKILL', executable: await rig.secondBuild(`build-${name}`) });
      expect(await rig.agentOf(ferret)).toEqual(agent);
      model.release();
      await answeredOnce('BETA', calls);
      // One conversation all along: the model still has the first answer.
      expect(model.asked.at(-1)?.body).toContain(said('ALPHA'));
    });

    it('wants to run a command while no daemon is there: it runs once, after the yes where it asks', async () => {
      const { daemon, model } = rig.here();
      const calls = model.asked.length;
      const mark = path.join(daemon.project, `ran-${name}.txt`);
      model.runs(`echo ran >> '${mark}'`, true);
      await sends('Leave a mark.');
      await asked(calls + 1);
      // Back on the first build, whose client is the one on PATH: the next agent starts there.
      await daemon.restart(
        async () => {
          model.release();
          await Bun.sleep(2_000);
        },
        { executable: path.join(daemon.bin, 'fyd') },
      );
      if (asks) {
        const card = await waitFor(
          rig.here(),
          'the question is a card',
          async () => await cardOf(rig.here(), ferret),
          found => found !== undefined,
        );
        expect(await readFile(mark, 'utf8').catch(() => '')).toBe('');
        await allows(card?.id ?? '');
      }
      await asked(calls + 2);
      await idle();
      expect(await readFile(mark, 'utf8')).toBe('ran\n');
      expect(await rig.agentOf(ferret)).toEqual(agent);
    });

    if (longCommands === true)
      it('asks about a long command with an Allow while the card shows it whole, and only then', async () => {
        const { daemon, model } = rig.here();
        const seen: unknown[] = [];
        const wanted: unknown[] = [];
        // Around the longest title a card holds (6 characters of it are the tool's), and around the longest input it shows (14 are its JSON).
        for (const length of [114, 115, 130, 200, 486, 487]) {
          const end = ` > long-${length}.txt`;
          const start = `echo ${length}`;
          const command = `${start}${'a'.repeat(length - start.length - end.length)}${end}`;
          const whole = length <= 486;
          const calls = model.asked.length;
          model.runs(command, false, true);
          await sends(`Run the one of ${length}.`);
          const card = await waitFor(
            rig.here(),
            `the question about ${length} characters is a card`,
            async () => await cardOf(rig.here(), ferret),
            // The card is Ferrets' record of the last look: the one answered before may still stand there.
            found => found?.what?.includes(`${start}a`) === true,
          );
          await allows(card?.id ?? '');
          await asked(calls + 2);
          await idle();
          const ran = await readFile(path.join(daemon.project, end.slice(3)), 'utf8').catch(() => '');
          seen.push({
            length,
            tool: card?.tool,
            rows: card?.options.map(option => option.kind),
            whole: card?.what === JSON.stringify({ command }),
            ran: ran !== '',
          });
          wanted.push({
            length,
            tool: length === 114 ? `bash: ${command}` : 'bash',
            rows: whole ? ['allow', 'deny'] : ['deny', 'deny'],
            whole,
            ran: whole,
          });
        }
        expect(seen).toEqual(wanted);
      });

    it('speaks to the new daemon as itself from its shell, and its end leaves no run behind', async () => {
      // Its shell also shows what it was given: the credential is there under one name of a ferret's, and masked in the chat.
      const own = path.join(rig.here().daemon.project, `${name}-own`);
      // Short on purpose: Copilot's title is the command itself, and a card whose title is cut has no Allow.
      rig.here().model.runs(`env > ${name}-own; env; fy signal done "SAID AFTER"`);
      await sends('Say you are done.');
      const at = `/v1/ferrets/${ferret}`;
      await waitFor(
        rig.here(),
        'the ferret is done',
        async () => {
          const card = asks ? await cardOf(rig.here(), ferret) : undefined;
          // The card is Ferrets' record of the last look: one just answered may still stand there, and is then refused as gone.
          if (card !== undefined)
            await rig.here().daemon.call('POST', `${at}/permission`, { kind: 'choice', requestId: card.id, number: 1 });
          return {
            finished: (await rig.here().daemon.call('GET', at)).json?.finishedAt as string | undefined,
            chat: await rig.chatOf(ferret),
          };
        },
        seen => seen.finished !== undefined,
      );
      expect((await rig.here().daemon.call('GET', `${at}/result`)).text).toContain('SAID AFTER');
      const given = (await readFile(own, 'utf8')).split('\n');
      const held =
        FERRET_CREDENTIAL_NAMES.map(key => given.find(line => line.startsWith(`${key}=`))).find(Boolean) ?? '';
      const credential = held.slice(held.indexOf('=') + 1);
      expect(credential.startsWith('fys_') && credential.length > 20).toBe(true);
      expect(await inChat(rig.here(), credential)).toBe(0);
      await waitFor(
        rig.here(),
        'its run is over',
        async () => await rig.agentOf(ferret),
        found => found === undefined,
      );
      // The ferret has ended: what its shell printed opens nothing any more.
      const late = await fetch(`${rig.here().daemon.url}${at}`, { headers: { authorization: `Bearer ${credential}` } });
      expect(late.status).toBe(401);
    });
  });
}
