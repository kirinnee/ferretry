/** The production {@link CliWorld}: the real terminal, environment, disk and network, wired once. */
import { existsSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { PREVIEW_BUILD } from '@ferretry/kernel/contract';
import type { TerminalIo } from '@ferretry/kernel/manifest';
import { addressOrAbsence, isLocalDaemonUrl } from '../lib/address.ts';
import {
  AS_OWNER_NOTE,
  credentialPlan,
  type Environment,
  LOST_CREDENTIAL_REFUSAL,
  ownFerretId,
} from '../lib/credential.ts';
import { EXIT, ShellError } from '../lib/errors.ts';
import { adminTokenPath, daemonRunPath, resolveHome } from '../lib/home.ts';
import type { CommandRegistry } from '../lib/registry.ts';
import type { CliWorld, Connection, Identity, Probe } from '../lib/world.ts';
import {
  daemonAddressing,
  inventoryCache,
  openFerretConnection,
  remoteRefusal,
  restartWaiting,
} from './daemon/ferret-connection.ts';
import { type Fetcher, HttpTransport } from './daemon/http-transport.ts';
import { ALONGSIDE_BINARIES, DAEMON_BINARY, type LaunchPorts, launchDaemon } from './daemon/launcher.ts';
import { assertOwnLoopbackListener } from './daemon/listener-guard.ts';
import { probeHealth } from './daemon/probe.ts';
import { readAdminToken } from './daemon/token-file.ts';
import { createPluginHost } from './plugin-host.ts';
import { createStatuslinePorts } from './statusline/index.ts';
import { terminalHiddenPrompt } from './terminal/hidden-prompt.ts';
import { terminalPrompt } from './terminal/prompt.ts';
import { BunDaemonProcess } from './daemon/process.ts';
import { createRunningUnitReader } from './daemon/running-unit.ts';
import { executable } from './daemon/executable.ts';

export interface WorldInputs {
  readonly io: TerminalIo;
  readonly environment: Environment;
  readonly userHome: string;
  readonly identity: Identity;
  /** The product name: it names the default home `~/.<product>`. */
  readonly product: string;
  readonly registry: CommandRegistry;
  /** Where this program lives; the daemon binary is looked for beside it. */
  readonly selfPath: string;
  /** The process ports the daemon launcher uses. Production leaves this out; tests must pass fakes so no test starts a real daemon. */
  readonly process?: Partial<Pick<LaunchPorts, 'exists' | 'executable' | 'which' | 'spawnDetached'>>;
  /** The network. Production leaves this out (the global `fetch`); tests pass a fake so no test reaches a socket. */
  readonly fetcher?: Fetcher;
}

export function createWorld(inputs: WorldInputs): CliWorld {
  const { io, environment, identity, registry } = inputs;
  const home = resolveHome(inputs.userHome, environment.FY_HOME, inputs.product);
  const fetcher: Fetcher = inputs.fetcher ?? ((url, init) => fetch(url, init));
  /** The kernel's run record, read each time: a daemon that has just started decides its own port and records it. */
  const addressing = daemonAddressing(environment, home, identity.binary);
  const { pinned, baseUrl } = addressing;
  // A named home whose daemon has recorded nothing has no address to dial: that is the answer "down" (the launcher then
  // waits for the record to appear), never a throw, and never the well-known port. `baseUrl` names the home instead.
  const probe = async (): Promise<Probe> => {
    const address = await addressOrAbsence(baseUrl);
    return typeof address === 'string'
      ? probeHealth(address, fetcher)
      : { state: 'down', baseUrl: address.home, why: 'it has recorded no address' };
  };
  const launch = async () =>
    launchDaemon({
      selfPath: inputs.selfPath,
      exists: inputs.process?.exists ?? existsSync,
      executable: inputs.process?.executable ?? executable,
      which: inputs.process?.which ?? (name => Bun.which(name)),
      spawnDetached:
        inputs.process?.spawnDetached ??
        ((command, env) => {
          const child = Bun.spawn([...command], {
            env: { ...env },
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
          });
          child.unref();
          return child;
        }),
      probe,
      sleep: milliseconds => Bun.sleep(milliseconds),
      nowMs: () => Date.now(),
      environment,
    });
  const serviceManager = new BunDaemonProcess();
  const restart = restartWaiting(io, identity.binary);
  const ferretId = ownFerretId(environment);
  const clientHeaders = {
    'x-ferretry-client': 'cli',
    ...(ferretId === undefined ? {} : { 'x-ferretry-session-id': ferretId }),
  };

  return {
    io,
    environment,
    identity,
    home,
    registry,
    probe,
    launch,
    prompt: terminalPrompt,
    stderrIsTty: Boolean(process.stderr.isTTY),
    statusline: createStatuslinePorts(home),
    promptHidden: terminalHiddenPrompt,
    runningUnit: createRunningUnitReader({
      home,
      runPath: daemonRunPath(home),
      run: serviceManager.run.bind(serviceManager),
    }),
    readText: path => Bun.file(path).text(),
    readRegularText: async path => {
      try {
        return (await lstat(path)).isFile() ? await Bun.file(path).text() : undefined;
      } catch {
        return undefined;
      }
    },
    host: createPluginHost({ home }),
    // The daemon control and the update machine are imported by the verbs that use them: they reach the update
    // contract and the service managers, which a `fy send` must not evaluate.
    async daemon(reads) {
      const { buildDaemonController } = await import('./daemon/control.ts');
      return buildDaemonController(
        {
          environment,
          io,
          home,
          userHome: inputs.userHome,
          product: inputs.product,
          clientName: identity.binary,
          daemonName: DAEMON_BINARY,
          selfPath: inputs.selfPath,
          fetcher,
          launch,
        },
        reads,
      );
    },
    async update(options, updateView) {
      const [
        { buildUpdateMachine },
        { DaemonUpdater },
        { previewDepsOf },
        { previewWayFor, updatePreview },
        { classifyInstallMethod },
      ] = await Promise.all([
        import('./update/machine.ts'),
        import('../lib/update/updater.ts'),
        import('./update/preview.ts'),
        import('../lib/update/preview.ts'),
        import('@ferretry/plugin-updates/contract'),
      ]);
      const machine = buildUpdateMachine(
        {
          environment,
          io,
          home,
          userHome: inputs.userHome,
          product: inputs.product,
          clientName: identity.binary,
          daemonName: DAEMON_BINARY,
          binaries: [identity.binary, DAEMON_BINARY],
          alongside: ALONGSIDE_BINARIES,
          selfPath: inputs.selfPath,
        },
        updateView,
      );
      // A preview build has its own way (every preview is 5.0.0 and unsigned); anything else goes on to the updater of releases.
      const facts = await machine.deps.facts.facts(machine.deps.lifecycle.installed());
      const way = previewWayFor(options, facts, classifyInstallMethod(facts), PREVIEW_BUILD);
      if (way !== undefined)
        return await updatePreview(
          way,
          options,
          previewDepsOf(machine.deps, { environment, home, version: identity.version, io }),
        );
      await new DaemonUpdater(machine.deps).update(options);
      return machine.exitCode();
    },
    async foreignHome(options) {
      // FY_URL names ANOTHER computer's daemon: this `fy` then talks to that one and the folder here does not matter (a Ferretry 4
      // puts its own loopback FY_URL into its ferrets' environment, so only a non-loopback address lets a verb through). The
      // `daemon` verbs act on this computer and are looked at all the same.
      const url = environment.FY_URL?.trim() ?? '';
      if (url !== '' && options?.actsHere !== true && !isLocalDaemonUrl(url)) return undefined;
      const { foreignHomeAnswerFor } = await import('./daemon/foreign-home.ts');
      return foreignHomeAnswerFor({
        home,
        selfPath: inputs.selfPath,
        product: inputs.product,
        userHome: inputs.userHome,
        binary: identity.binary,
      });
    },
    async connect({ asOwner, ferretBearer }): Promise<Connection> {
      // A verb that acts only as its ferret presents that credential and nothing else: no `FY_TOKEN`, no `--as-owner`, no admin token.
      if (ferretBearer !== undefined)
        return await openFerretConnection({ environment, addressing, restart, fetcher, bearer: ferretBearer });
      const plan = credentialPlan(environment, { asOwner });
      if (plan.kind === 'lost') throw new ShellError(LOST_CREDENTIAL_REFUSAL, EXIT.failure);
      if (plan.kind === 'admin' && plan.why === 'as-owner') io.err(`${identity.binary}: ${AS_OWNER_NOTE}\n`);
      // A ferret never starts a daemon: it exists because one ran. Its connection is the same one the slim `mcp serve` opens.
      if (plan.kind === 'ferret')
        return await openFerretConnection({ environment, addressing, restart, fetcher, bearer: plan.bearer });
      let address = await addressOrAbsence(baseUrl);
      if (typeof address === 'string' && plan.kind !== 'explicit' && !isLocalDaemonUrl(address))
        throw new ShellError(remoteRefusal(address));
      // The daemon starts itself on the first command of a person's shell. A named home that has recorded no address
      // has no daemon: THAT home's daemon is started (the launcher waits for the record it writes), never the one at 7457.
      if (typeof address !== 'string' || (!pinned && isLocalDaemonUrl(address) && (await probe()).state === 'down')) {
        const launched = await launch();
        if (!launched.started) throw new ShellError(launched.why);
        address = launched.baseUrl;
      }
      const transport = new HttpTransport({
        baseUrl,
        headers: clientHeaders,
        fetcher,
        authorization: async () =>
          `Bearer ${plan.kind === 'explicit' ? plan.token : await readAdminToken(adminTokenPath(home))}`,
        ...(plan.kind === 'explicit'
          ? {}
          : {
              // The address is read again for every request, so it is judged again for every request, BEFORE the
              // token is read (S57): one checked at connect time says nothing about where the next request goes.
              beforeSend: async (base: string) => {
                if (!isLocalDaemonUrl(base)) throw new ShellError(remoteRefusal(base));
                await assertOwnLoopbackListener(base, 'the daemon admin token');
              },
            }),
      });
      const inventory = inventoryCache(transport, addressing.instance);
      return { baseUrl: address, transport, inventory };
    },
  };
}
