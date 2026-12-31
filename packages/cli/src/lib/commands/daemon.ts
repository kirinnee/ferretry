/** `fy daemon status|start|stop|restart|install|uninstall|logs|which|reset` (§1.4). The daemon starts itself on the first other command (§9.1). */
import { toolsLine, toolsLineWords } from '@ferretry/std';
import { DaemonUpdateViewSchema } from '@ferretry/plugin-updates/contract';
import { z } from 'zod';
import type { Manifest, PluginClient } from '@ferretry/kernel/manifest';
import { optionOn } from '../argv.ts';
import type { DaemonController } from '../daemon/controller.ts';
import { ClientResetInventory } from '../daemon/reset-inventory.ts';
import { pluginWord, terminalLine, WORK_PLUGINS } from '@ferretry/kernel/contract';
import { EXIT } from '../errors.ts';
import { judgePlugin } from '../guard.ts';
import { workFileState } from '../plugins-file.ts';
import { readFile, waitingSentences } from './config.ts';
import { StartLineRowsSchema, startLineWords } from './start-line-words.ts';
import { downLines, readSupervisor, readTunnel, supervisorJson, supervisorLines } from './daemon-supervisor.ts';
import { MidTurnUnreadableError } from '../update/mid-turn.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';

/** The route the app's limits panel reads; `fy daemon status` reads the same one (Terminals owns it). */
const LIMITS_ROUTE = 'GET /v1/cgroups/config';

/**
 * Only the words of the limits view this verb prints: the daemon writes the sentences once, so the terminal and the app
 * say the same thing (docs/ferret-limits.md). Everything else in the view is the app's.
 */
const LimitsWordsSchema = z.object({ lines: z.array(z.string()), warnings: z.array(z.string()) });

/**
 * The `limits` block of `fy daemon status` (today's `Limits:` block): what ferret limits are in force and whether they
 * work, in the daemon's own words. NOTHING, rather than a failure, for every reason the read can fail — Terminals off,
 * an older daemon with no such route, a daemon that stopped since the probe — because `status` reports on the daemon and
 * its exit code is the daemon's, never this block's.
 */
async function limitsLines(ctx: ShellContext): Promise<readonly string[]> {
  try {
    const view = LimitsWordsSchema.parse(await ctx.client('terminals').call(LIMITS_ROUTE));
    const words = [...view.lines, ...view.warnings.map(warning => `warning: ${warning}`)];
    const [first, ...rest] = words;
    return first === undefined ? [] : [`limits   ${first}`, ...rest.map(line => `         ${line}`)];
  } catch {
    return [];
  }
}

/** The `start line` read: NOTHING for every reason it can fail (the block is advice, never the status's exit code). */
async function startLineLines(ctx: ShellContext): Promise<readonly string[]> {
  try {
    return startLineWords(StartLineRowsSchema.parse(await ctx.client('ferrets').call('GET /v1/ferrets')));
  } catch {
    return [];
  }
}

/**
 * The `tools` line of `fy daemon status`: while tmux is missing, that no ferret can start and where it is put right (the app's first page
 * says the same sentence, from the same function). NOTHING for every reason the read can fail, as the lines above.
 */
async function toolsLines(ctx: ShellContext): Promise<readonly string[]> {
  try {
    return toolsLineWords(toolsLine(await ctx.client('onboarding').call('GET /v1/onboarding/tools')));
  } catch {
    return [];
  }
}

/**
 * The `work` line of `fy daemon status`: why Board, Agenda and Topics are off and the one command that cures it, read from
 * `config/plugins.yaml` (the daemon picks its plugins at boot, so a file that already says on needs a restart).
 */
async function workLines(ctx: ShellContext, off: readonly string[]): Promise<readonly string[]> {
  if (off.length === 0) return [];
  const binary = ctx.world.identity.binary;
  const titled = (ids: readonly string[]): string => {
    const names = ids.map(id => ctx.surfaces.titles[id] ?? id);
    return names.length < 2
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
  };
  let file: { readonly text: string; readonly state?: string | undefined } | undefined;
  try {
    file = await readFile(ctx, 'plugins.yaml');
  } catch {
    file = undefined;
  }
  const states = off.map(id => ({
    id,
    state: file === undefined ? undefined : workFileState(file.text, file.state, id),
  }));
  const of = (wanted: string): string[] => states.filter(item => item.state === wanted).map(item => item.id);
  const lines: string[] = [];
  if (of('restart').length > 0)
    lines.push(
      `work     ${titled(of('restart'))} on in config/plugins.yaml but not started: restart the daemon with \`${binary} daemon restart\``,
    );
  const waits = of('held').length > 0 ? await waitingSentences(ctx, 'plugins.yaml') : [];
  if (of('held').length > 0)
    lines.push(
      `work     ${titled(of('held'))} wait for you in config/plugins.yaml${waits.length === 0 ? '' : `: ${waits.map(terminalLine).join('; ')}`} (see what waits: \`${binary} config confirm\`), then \`${binary} daemon restart\``,
    );
  for (const id of of('own-line'))
    lines.push(`work     ${titled([id])} turned off in config/plugins.yaml: \`${binary} plugin on ${pluginWord(id)}\``);
  const unread = states.filter(item => item.state === undefined || item.state === 'work-off').map(item => item.id);
  if (unread.length > 0)
    lines.push(
      `work     ${titled(unread)} off until you turn Work on: \`${binary} plugin on ${unread.includes('agenda') ? 'agenda' : (unread[0] ?? '')}\``,
    );
  return lines;
}

export const daemonStatus: ShellVerb = async ctx => {
  const { io, identity } = ctx.world;
  const probe = await ctx.world.probe();
  const supervisor = await readSupervisor(ctx, probe.state === 'up');
  // V-0243: `--json` is the machine-readable answer; it carries the probe's own facts and reads no plugin inventory.
  // 5.0's keys {running, baseUrl, version|why, protocol} stay, and today's {daemon, reachability, orphan, supervisor, ...} join them.
  if (optionOn(ctx.invocation, 'json')) {
    const seen = probe.state === 'down' ? undefined : probe.health;
    const tunnel = seen === undefined ? undefined : await readTunnel(ctx);
    io.out(
      `${JSON.stringify({
        ...(probe.state === 'down'
          ? { running: false, baseUrl: probe.baseUrl, why: probe.why }
          : { running: true, baseUrl: probe.baseUrl, version: probe.health.version, protocol: probe.health.protocol }),
        ...supervisorJson(supervisor, { up: seen !== undefined, health: seen, tunnel }),
      })}\n`,
    );
    return probe.state === 'down' ? EXIT.failure : EXIT.ok;
  }
  if (probe.state === 'down') {
    io.err(
      `daemon  not running at ${probe.baseUrl} (${probe.why})\n${downLines(supervisor, identity.binary).join('\n')}\nstart it with \`${identity.binary} daemon start\`\n`,
    );
    return EXIT.failure;
  }
  const lines = [
    `daemon   running at ${probe.baseUrl}`,
    `version  ${probe.health.version}`,
    `protocol ${String(probe.health.protocol)}`,
  ];
  try {
    const inventory = await (await ctx.deps()).inventory.current();
    const off = inventory.plugins.filter(held => !held.on).map(held => held.id);
    const apart = ctx.world.registry.plugins.filter(entry => {
      const verdict = judgePlugin(inventory, ctx.surfaces.compiled, entry.id);
      return !verdict.ok && verdict.reason !== 'off';
    });
    const workOff = WORK_PLUGINS.filter(id => off.includes(id));
    lines.push(
      `plugins  ${String(inventory.plugins.length)} plugins, ${String(off.length)} off${off.length > 0 ? ` (${off.join(', ')})` : ''}`,
      ...(await workLines(ctx, workOff)),
      apart.length === 0
        ? `contract every plugin of this ${identity.binary} agrees with the daemon`
        : `contract ${apart.map(entry => entry.id).join(', ')} differ or are missing: restart the daemon with \`${identity.binary} daemon restart\``,
    );
  } catch (error) {
    lines.push(`plugins  not read: ${error instanceof Error ? error.message : String(error)}`);
  }
  lines.push(...(await limitsLines(ctx)));
  lines.push(...(await startLineLines(ctx)));
  lines.push(...(await toolsLines(ctx)));
  const { lines: supervised, remedy } = supervisorLines(supervisor, identity.binary, await readTunnel(ctx));
  io.out(`${[...lines, ...supervised].join('\n')}\n`);
  // Still exit 0: an orphan serves, which is the question a script asks. The remedy is said instead, on the error stream.
  if (remedy !== undefined) io.err(`${remedy}\n`);
  return EXIT.ok;
};

export const daemonStart: ShellVerb = async ctx => {
  const probe = await ctx.world.probe();
  if (probe.state === 'up') {
    ctx.world.io.out(`the daemon is already running at ${probe.baseUrl}\n`);
    return EXIT.ok;
  }
  const launched = await ctx.world.launch();
  if (!launched.started) {
    ctx.world.io.err(`${launched.why}\n`);
    return EXIT.failure;
  }
  ctx.world.io.out(`the daemon is running at ${launched.baseUrl}\n`);
  return EXIT.ok;
};

/**
 * The process-control verbs run one {@link DaemonController} method each. The two reads that need the daemon are
 * made through the guarded client, and only while the daemon answers: asking would otherwise start the daemon a
 * `stop` or `reset` has just been told to take down.
 */
const controlled =
  (run: (controller: DaemonController, ctx: ShellContext) => Promise<void>): ShellVerb =>
  async ctx => {
    const { world } = ctx;
    if (world.daemon === undefined) {
      world.io.err('This fy has no local daemon-control adapters.\n');
      return EXIT.unavailable;
    }
    // EACH of the three counts is asked only while the daemon answers, like the mid-turn read: a daemon that died since
    // the controller's probe is not started by a read in the middle of a reset.
    const whileAnswering = (id: Manifest['id']): Pick<PluginClient, 'call'> => ({
      call: async (route, init) => {
        if ((await world.probe()).state !== 'up') throw new Error('the daemon stopped answering');
        return await ctx.client(id).call(route, init);
      },
    });
    const built = await world.daemon({
      resetInventory: new ClientResetInventory(
        whileAnswering('vault'),
        whileAnswering('access'),
        whileAnswering('ferrets'),
      ),
      turns: {
        // A daemon that is down has nothing to wait for (0); one that answers but whose count cannot be read says so,
        // and `--when-idle` then refuses instead of going ahead (`passMidTurn`).
        midTurn: async () => {
          if ((await world.probe()).state !== 'up') return 0;
          try {
            return DaemonUpdateViewSchema.parse(await ctx.client('updates').call(MID_TURN_ROUTE)).midTurn;
          } catch {
            throw new MidTurnUnreadableError();
          }
        },
        // Only asked after a count was read, so the daemon answers; an older build has no such field and says `undefined`.
        losing: async () => DaemonUpdateViewSchema.parse(await ctx.client('updates').call(MID_TURN_ROUTE)).losing,
      },
    });
    await run(built.controller, ctx);
    return built.exitCode();
  };

/** The Updates plugin's read of the daemon's own account of itself, which counts the ferrets mid-turn. */
const MID_TURN_ROUTE = 'GET /v1/daemon/update';

export const daemonStop: ShellVerb = controlled(async controller => controller.stop());

/** V-0237: `--when-idle` waits until no ferret is mid-turn; without it the restart goes ahead and ferrets keep running. */
export const daemonRestart: ShellVerb = controlled(async (controller, ctx) =>
  controller.restart(optionOn(ctx.invocation, 'when-idle') ? { whenIdle: true } : {}),
);

export const daemonInstall: ShellVerb = controlled(async controller => controller.install());
export const daemonUninstall: ShellVerb = controlled(async controller => controller.uninstall());
export const daemonWhich: ShellVerb = controlled(async (controller, ctx) =>
  controller.which({ json: optionOn(ctx.invocation, 'json') }),
);
export const daemonLogs: ShellVerb = controlled(async (controller, ctx) =>
  controller.logs({ follow: optionOn(ctx.invocation, 'follow') || optionOn(ctx.invocation, 'f') }),
);
export const daemonReset: ShellVerb = controlled(async (controller, ctx) =>
  controller.reset({ yes: optionOn(ctx.invocation, 'yes') || optionOn(ctx.invocation, 'y') }),
);
