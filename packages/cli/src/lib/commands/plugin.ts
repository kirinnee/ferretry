/** `fy plugin …` (§3.6): list, show, on and off are complete; on and off check here and write `config/plugins.yaml` through the kernel. */
import { DaemonRefusal, EXIT, errorText, ShellError } from '../errors.ts';
import { renderTable } from '../render.ts';
import type { PluginInventory } from '../world.ts';
import {
  planSwitch,
  pluginWord,
  SIMPLE_MODE_ON_NOTE,
  simpleModeOf,
  skeletonSentence,
  spokenAsMany,
  spokenPlugin,
  switchNote,
  switchedPluginsText,
  waitingInTerminal,
} from '@ferretry/kernel/contract';
import { KERNEL, PutSchema, readFile, waitingSentences, writtenSentence } from './config.ts';
import { daemonUrlPinned } from '../address.ts';
import { optionOn } from '../argv.ts';
import { inPane } from '../credential.ts';
import type { Manifest } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { fitsSeveral, nameWithId, pluginsNamed } from '../plugin-names.ts';
import { manifestsOf } from '../registry.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';

const count = (list: readonly unknown[] | undefined): number => list?.length ?? 0;

function addsSummary(manifest: Manifest | undefined): string {
  const actions = manifest?.actions;
  const ui = manifest?.ui;
  const parts = [
    [count(actions?.cli), 'verb'],
    [count(actions?.routes), 'route'],
    [count(actions?.agentTools), 'tool'],
    [count(ui?.screens), 'screen'],
  ] as const;
  const named = parts.filter(([n]) => n > 0).map(([n, noun]) => `${String(n)} ${noun}${n === 1 ? '' : 's'}`);
  return named.length === 0 ? '-' : named.join(', ');
}

function contractState(
  inventory: PluginInventory,
  compiled: Readonly<Record<string, string>>,
  id: string,
): 'same' | 'differs' | 'daemon only' | 'fy only' {
  const entry = inventory.plugins.find(candidate => candidate.id === id);
  const ours = compiled[id];
  if (entry === undefined) return 'fy only';
  if (ours === undefined) return 'daemon only';
  return entry.contract === ours ? 'same' : 'differs';
}

const titleOf = (ctx: ShellContext, id: string): string =>
  ctx.world.registry.plugins.find(entry => entry.id === id)?.facts.title ?? id;

/**
 * The id a typed word means: the name on the screens or the id. One that fits two plugins ("loops": the id of Watches, the name of
 * the plugin `rounds`) is answered with both and never taken for one of them; one that fits none is handed back as typed.
 */
async function chosen(
  ctx: ShellContext,
  typed: string,
  verb: 'show' | 'on' | 'off',
  inventory: () => Promise<PluginInventory | undefined>,
): Promise<string> {
  const fits = pluginsNamed(
    ctx.world.registry.plugins.map(entry => ({ id: entry.id, title: entry.facts.title })),
    typed,
  );
  if (fits.length < 2) return fits[0]?.id ?? typed;
  const held = await inventory();
  throw new ShellError(
    fitsSeveral(
      typed,
      fits,
      `${ctx.world.identity.binary} plugin ${verb}`,
      id => held?.plugins.find(candidate => candidate.id === id)?.on,
    ),
  );
}

export const pluginList: ShellVerb = async ctx => {
  const inventory = await (await ctx.deps()).inventory.current();
  const compiled = ctx.surfaces.compiled;
  const rows: string[][] = [];
  const manifests = await manifestsOf(ctx.world.registry);
  for (const entry of ctx.world.registry.plugins) {
    const held = inventory.plugins.find(candidate => candidate.id === entry.id);
    rows.push([
      entry.facts.title,
      entry.id,
      entry.facts.core ? 'core' : 'code',
      held === undefined ? '-' : held.on ? 'on' : 'off',
      entry.facts.version,
      contractState(inventory, compiled, entry.id),
      addsSummary(manifests.get(entry.id)),
      ctx.graph.dependentsOf(entry.id).join(', ') || '-',
    ]);
  }
  for (const held of inventory.plugins)
    if (compiled[held.id] === undefined)
      rows.push(['-', held.id, 'data', held.on ? 'on' : 'off', '-', 'daemon only', '-', '-']);
  ctx.world.io.out(
    `${renderTable(['NAME', 'ID', 'KIND', 'STATE', 'VERSION', 'CONTRACT', 'ADDS', 'NEEDED BY'], rows)}\n`,
  );
  return EXIT.ok;
};

function names(
  list: readonly (string | { readonly items: string } | { readonly resolver: string })[] | undefined,
): string {
  if (list === undefined || list.length === 0) return '-';
  return list
    .map(entry =>
      typeof entry === 'string'
        ? entry
        : 'items' in entry
          ? `what installed ${entry.items} items name`
          : `the hosts its ${entry.resolver} setting names`,
    )
    .join(', ');
}

export const pluginShow: ShellVerb = async ctx => {
  const typed = ctx.invocation.args[0];
  if (typed === undefined) throw new ShellError(`usage: ${ctx.world.identity.binary} plugin show <id>`, EXIT.usage);
  const inventory = await (await ctx.deps()).inventory.current();
  const id = await chosen(ctx, typed, 'show', async () => inventory);
  const entry = ctx.world.registry.plugins.find(candidate => candidate.id === id);
  const held = inventory.plugins.find(candidate => candidate.id === id);
  if (entry === undefined) {
    if (held === undefined)
      throw new ShellError(`no plugin "${id}" (see \`${ctx.world.identity.binary} plugin list\`)`);
    ctx.world.io.out(
      `${id}  data plugin, ${held.on ? 'on' : 'off'}\nThis fy has no copy of it; the daemon holds its manifest.\n`,
    );
    return EXIT.ok;
  }
  const manifest = await entry.manifest();
  const edges = ctx.graph.edges(id);
  const lines = [
    `${manifest.title} (${id}) ${manifest.version}  ${manifest.core ? 'core' : 'code'} plugin, ${held === undefined ? 'not known to the daemon' : held.on ? 'on' : 'off'}`,
    `contract  ${contractState(inventory, ctx.surfaces.compiled, id)}`,
    `needs     ${names(edges.needs)}`,
    `uses      ${names(edges.uses)}`,
    `needed by ${names(ctx.graph.dependentsOf(id))}`,
    `adds      ${addsSummary(manifest)}`,
    `verbs     ${names(manifest.actions?.cli?.map(verb => verb.verb))}`,
    `tools     ${names(manifest.actions?.agentTools?.map(tool => tool.name))}`,
    `screens   ${names(manifest.ui?.screens?.map(screen => screen.id))}`,
    `offers    ${names(manifest.hooks?.offers?.map(offer => offer.hook.name))}`,
    `takes     ${names(manifest.hooks?.takes?.map(take => take.hook.name))}`,
    `state     ${names(manifest.data?.state?.map(file => file.path))}`,
    `config    ${names(manifest.data?.config?.map(file => ('file' in file ? String(file.file) : String((file as { name?: unknown }).name))))}`,
    `reaches   roots ${names(manifest.permissions?.roots)}; network ${names(manifest.permissions?.network)}; runs ${names(manifest.permissions?.spawn)}; secrets by name ${names(manifest.permissions?.secrets)}`,
  ];
  ctx.world.io.out(`${lines.join('\n')}\n`);
  return EXIT.ok;
};

const PLUGINS_FILE = 'plugins.yaml';

/** `plugins.yaml` after `ids` are turned `to` (the kernel's one edit: `switchedPluginsText`); `undefined` if nothing changes. */
function switchedText(
  ctx: ShellContext,
  existing: string,
  ids: readonly string[],
  to: 'on' | 'off',
): string | undefined {
  const binary = ctx.world.identity.binary;
  const edit = switchedPluginsText(
    existing,
    ids,
    to,
    id => ctx.world.registry.plugins.find(entry => entry.id === id)?.facts.startsOff === true,
  );
  if (edit.kind === 'unreadable')
    throw new ShellError(
      `config/${PLUGINS_FILE} cannot be read as it is; fix it first (\`${binary} config show ${PLUGINS_FILE}\`, then \`${binary} config check\`)`,
    );
  return edit.kind === 'text' ? edit.text : undefined;
}

/** The plugins' names as a sentence: "Board and Watches (loops)". */
const titleList = (ctx: ShellContext, ids: readonly string[]): string => {
  const titles = ids.map(id => nameWithId({ id, title: titleOf(ctx, id) }));
  return titles.length < 2
    ? (titles[0] ?? '')
    : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1] ?? ''}`;
};

/** Whether a sentence about these plugins is in the plural: more than one, or one whose name is (Watches, Loops). */
const plural = (ids: readonly string[]): boolean => ids.length !== 1 || ids.some(spokenAsMany);
const areOrIs = (ids: readonly string[]): string => (plural(ids) ? 'are' : 'is');

/** "start" or "stop", in the form that agrees with the plugins the sentence names. */
const acts = (to: 'on' | 'off', ids: readonly string[]): string =>
  `${to === 'on' ? 'start' : 'stop'}${plural(ids) ? '' : 's'}`;

/** A failure's own reason on one line, cut before any advice to run it under another home: that is for the person to judge, not this verb to repeat. */
const oneLine = (message: string): string =>
  (message.split('Run this again with')[0] ?? message).trim().split('\n')[0] ?? '';

/** What to say about the ferrets when the unit is restarted, by what its KillMode is known to be. */
const KILL_MODE_WARNING = {
  process: '',
  other: 'This unit has no KillMode=process, so restarting it stops running ferrets too.\n',
  unknown: 'Could not check its KillMode, so restarting it may stop running ferrets too.\n',
} as const;

/** A restart that began and then timed out waiting for the daemon (the controller's own words). */
const NOT_READY = /did not become ready/u;

/**
 * How to restart a daemon `fy daemon restart` could not: the exact command for the unit the RUNNING daemon is in (read-only,
 * from its pid), with a warning when that unit would take the ferrets down with it; the generic words when no unit is found.
 * Never another home, never a guess.
 */
async function restartAdvice(ctx: ShellContext): Promise<string> {
  const found = await ctx.world.runningUnit?.();
  if (found === undefined) return 'Restart it the way it was installed.\n';
  return `Restart it with \`systemctl --user restart ${found.unit}\`.\n${KILL_MODE_WARNING[found.killMode]}`;
}

/**
 * The daemon picks its plugins at boot, so a written `plugins.yaml` changes nothing until it restarts. A person at the
 * machine gets it done in one command: this restarts the daemon through `fy daemon restart` (the same verb, so the
 * same lifecycle claim, and ferrets keep running through it: docs/updating.md), then reads the RUNNING inventory and
 * says what it shows. `--no-restart` only says the command. `already`: the file needed no write, the daemon was behind it.
 */
async function restartOrSay(
  ctx: ShellContext,
  ids: readonly string[],
  to: 'on' | 'off',
  shown: readonly string[],
  already: boolean,
): Promise<number> {
  const { io, identity } = ctx.world;
  const lead = already ? `config/${PLUGINS_FILE} already turns ${titleList(ctx, ids)} ${to}; ` : '';
  const running = (await (await ctx.deps()).inventory.current()).plugins;
  // A write that leaves the running set as it was has nothing to restart (a hand edit the daemon already matched).
  if (!already && shown.every(id => running.find(held => held.id === id)?.on === (to === 'on'))) {
    io.out(`The daemon already runs ${titleList(ctx, shown)} that way, so it was not restarted.\n`);
    return EXIT.ok;
  }
  // `--no-restart` parses as `restart: false` (argv.ts).
  if (ctx.invocation.options.restart === false) {
    io.out(
      `${lead}${titleList(ctx, shown)} ${acts(to, shown)} when the daemon restarts: \`${identity.binary} daemon restart\`\n`,
    );
    return EXIT.ok;
  }
  // A pinned `FY_URL` names a daemon this `fy` does not control (it may be another home or machine): restarting the local one would restart the wrong daemon.
  if (daemonUrlPinned(ctx.world.environment)) {
    io.out(
      `${lead}${titleList(ctx, shown)} ${acts(to, shown)} when that daemon restarts: FY_URL names it, so restart it on its own machine with \`${identity.binary} daemon restart\`\n`,
    );
    return EXIT.ok;
  }
  io.out(
    already
      ? `${lead}restarting the daemon to ${to === 'on' ? 'start' : 'stop'} ${ids.length === 1 ? 'it' : 'them'}.\n`
      : `Restarting the daemon so ${titleList(ctx, shown)} ${acts(to, shown)}.\n`,
  );
  const written = `config/${PLUGINS_FILE} is written (${titleList(ctx, shown)} ${to})`;
  const notRestarted = async (reason?: string): Promise<string> => {
    // A timeout comes AFTER the restart was issued, so "did not restart" would be untrue.
    const state = reason !== undefined && NOT_READY.test(reason) ? 'did not come back ready' : 'did not restart';
    return `${written}; the daemon ${state}, so ${titleList(ctx, shown)} ${acts(to, shown)} on its next restart.\n${reason === undefined ? '' : `${reason}\n`}${await restartAdvice(ctx)}`;
  };
  let code: number;
  try {
    code = await ctx.runVerb(['daemon', 'restart']);
  } catch (error) {
    io.err(await notRestarted(oneLine(errorText(error))));
    return EXIT.failure;
  }
  if (code !== EXIT.ok) {
    io.err(await notRestarted());
    return code;
  }
  let inventory: PluginInventory;
  try {
    inventory = await (await ctx.deps()).inventory.refresh();
  } catch (error) {
    io.err(
      `${written} and the daemon restarted, but what it runs could not be read afterwards.\n${oneLine(errorText(error))}\nCheck with \`${identity.binary} plugin list\`.\n`,
    );
    return EXIT.failure;
  }
  const wrong = ids.filter(id => inventory.plugins.find(held => held.id === id)?.on !== (to === 'on'));
  if (wrong.length > 0)
    throw new ShellError(
      `The daemon restarted, but ${titleList(ctx, wrong)} ${areOrIs(wrong)} still ${to === 'on' ? 'off' : 'on'} (see \`${identity.binary} plugin list\`)`,
    );
  io.out(`${titleList(ctx, ids)} ${areOrIs(ids)} now ${to}.\n`);
  return EXIT.ok;
}

/** The file already says what was asked: held for the owner, behind a daemon that has not restarted, or truly done. */
async function alreadyWritten(
  ctx: ShellContext,
  file: Awaited<ReturnType<typeof readFile>>,
  ids: readonly string[],
  to: 'on' | 'off',
  shown: readonly string[],
): Promise<number> {
  const { io, identity } = ctx.world;
  if (file.state === 'pending') {
    io.out(
      `${titleList(ctx, shown)} ${acts(to, shown)} on the next daemon restart only once it is confirmed. ${waitingInTerminal({ file: PLUGINS_FILE, binary: identity.binary, sentences: await waitingSentences(ctx, PLUGINS_FILE) })}\n  After you confirm it: \`${identity.binary} daemon restart\`\n`,
    );
    // Not in effect: a script that turned a plugin on or off must not think it did.
    return EXIT.failure;
  }
  const inventory = await (await ctx.deps()).inventory.current();
  const behind = ids.filter(id => inventory.plugins.find(held => held.id === id)?.on !== (to === 'on'));
  if (behind.length === 0) {
    ctx.world.io.out(`${titleList(ctx, ids)} ${areOrIs(ids)} already ${to}.\n`);
    return EXIT.ok;
  }
  return restartOrSay(ctx, behind, to, behind, true);
}

/**
 * The one write: read `plugins.yaml` and its etag, edit it, `PUT` it (the kernel's person-only, loosening-held route, the
 * way `fy config write` does), then restart the daemon so it takes effect. A stale etag is read again and tried once
 * more; a refusal (an agent, a bad file) is the kernel's own sentence and means nothing changed.
 */
async function writePlugins(
  ctx: ShellContext,
  plan: { readonly ids: readonly string[]; readonly shown: readonly string[] },
  to: 'on' | 'off',
): Promise<number> {
  const { io, identity } = ctx.world;
  // Turning one work plugin on turns Work on and keeps the other two off by their own lines: only `ids` start.
  const { ids, shown } = plan;
  for (let attempt = 0; ; attempt += 1) {
    const file = await readFile(ctx, PLUGINS_FILE);
    const text = switchedText(ctx, file.text, ids, to);
    // Simple mode on: the loader ignores every `plugins:` line, so a switch is written (or already is) and changes nothing yet.
    const simple = simpleModeOf(file.text) === true;
    if (text === undefined && simple) {
      io.out(
        `${titleList(ctx, ids)} ${areOrIs(ids)} already ${to} in config/${PLUGINS_FILE}, but ${SIMPLE_MODE_ON_NOTE}.\n`,
      );
      return EXIT.ok;
    }
    if (text === undefined) return alreadyWritten(ctx, file, ids, to, shown);
    try {
      const written = PutSchema.parse(
        await ctx.client(KERNEL).call('PUT /v1/config/file', {
          body: { path: PLUGINS_FILE, text, etag: file.etag },
        }),
      );
      if (written.outcome === 'pending') {
        io.out(
          `${writtenSentence(written, PLUGINS_FILE, identity.binary, file.state === 'pending')}\n  ${simple ? `Once you confirm it, it is written, but ${SIMPLE_MODE_ON_NOTE}.` : `Once you confirm it, ${titleList(ctx, shown)} ${acts(to, shown)} on the next daemon restart: \`${identity.binary} daemon restart\``}\n`,
        );
        return EXIT.failure;
      }
      if (simple) {
        io.out(`Turned ${titleList(ctx, ids)} ${to} in config/${PLUGINS_FILE}, but ${SIMPLE_MODE_ON_NOTE}.\n`);
        return EXIT.ok;
      }
      io.out(`Turned ${titleList(ctx, ids)} ${to}.\n`);
      return restartOrSay(ctx, ids, to, shown, false);
    } catch (error) {
      if (!(error instanceof DaemonRefusal) || error.status !== 409) throw error;
      if (attempt > 0)
        throw new ShellError(
          `config/${PLUGINS_FILE} changed twice while it was being written; nothing was changed, run the command again`,
        );
    }
  }
}

const AskedSchema = z.looseObject({ text: z.string().min(1) });

/** `fy plugin on|off <id> --why "…"` in a ferret's own pane: the ask, by the ferret's own credential. Nothing is switched here. */
async function askForPlugin(ctx: ShellContext, id: string, to: 'on' | 'off'): Promise<number> {
  const why = ctx.invocation.options.why;
  if (typeof why !== 'string' || why.trim() === '')
    throw new ShellError(
      `Only the owner turns a plugin ${to}. Ask for it, with the reason in plain words: ${ctx.world.identity.binary} plugin ${to} ${pluginWord(id)} --why "<reason>"`,
      EXIT.usage,
    );
  const answer = AskedSchema.parse(await ctx.client(KERNEL).tool('plugin_ask', { ids: [id], to, why }));
  ctx.world.io.out(`${answer.text}\n`);
  return EXIT.ok;
}

/** `fy plugin off <id>` / `on <id>`: the checks a person needs said plainly, then the one write of `config/plugins.yaml`. */
async function switchPlugin(ctx: ShellContext, to: 'on' | 'off'): Promise<number> {
  const binary = ctx.world.identity.binary;
  // A ferret's pane may not turn plugins on or off, nor restart the daemon through this verb: it ASKS (`plugin_ask`), and a person decides.
  // A word that fits two plugins is said there too (from what this program knows itself).
  const pane = inPane(ctx.world.environment);
  const typed = ctx.invocation.args[0];
  const id =
    typed === undefined
      ? undefined
      : await chosen(ctx, typed, to, async () => (pane ? undefined : await (await ctx.deps()).inventory.current()));
  if (id === undefined)
    throw new ShellError(`usage: ${binary} plugin ${to} <id>${pane ? ' --why "<reason>"' : ''}`, EXIT.usage);
  if (pane) return await askForPlugin(ctx, id, to);
  const entry = ctx.world.registry.plugins.find(candidate => candidate.id === id);
  if (entry === undefined) throw new ShellError(`no plugin "${id}" in this ${binary} (see \`${binary} plugin list\`)`);
  const inventory = await (await ctx.deps()).inventory.current();
  const plan = planSwitch({
    subject: { id, title: entry.facts.title, core: entry.facts.core },
    to,
    graph: ctx.graph,
    running: plugin => inventory.plugins.find(held => held.id === plugin)?.on,
    withDependents: optionOn(ctx.invocation, 'with-dependents'),
    withNeeds: optionOn(ctx.invocation, 'with-needs'),
  });
  if (plan.kind === 'refused') {
    const refusal = plan.refusal;
    const named = (other: string): string =>
      spokenPlugin(other) === other ? other : `${spokenPlugin(other)} (${other})`;
    const own = nameWithId({ id, title: entry.facts.title });
    if (refusal.kind === 'core')
      throw new ShellError(
        `${entry.facts.title} is a core piece; core pieces cannot be turned ${to === 'off' ? 'off' : 'on or off'}`,
      );
    if (refusal.kind === 'needed-by')
      throw new ShellError(
        `${own} is needed by ${refusal.ids.map(named).join(', ')}; turning it off stops them too. Run \`${binary} plugin off ${pluginWord(id)} --with-dependents\` to confirm.`,
      );
    throw new ShellError(
      `${own} needs ${refusal.ids.map(named).join(', ')}, which ${areOrIs(refusal.ids)} off. Run \`${binary} plugin on ${pluginWord(id)} --with-needs\` to turn them on too.`,
    );
  }
  const note = switchNote(id, to, binary, inventory.plugins.find(held => held.id === 'rounds')?.on === true);
  if (note !== undefined && to === 'off') ctx.world.io.out(`${note}\n`);
  const code = await writePlugins(ctx, plan, to);
  if (note !== undefined && to === 'on') ctx.world.io.out(`${note}\n`);
  return code;
}

/** Data plugins (add, install, check) are not built yet. */
function unwired(ctx: ShellContext, what: string): number {
  ctx.world.io.err(`${skeletonSentence(what)}\n`);
  return EXIT.unavailable;
}

export const pluginOn: ShellVerb = ctx => switchPlugin(ctx, 'on');
export const pluginOff: ShellVerb = ctx => switchPlugin(ctx, 'off');
export const pluginInstall: ShellVerb = async ctx => unwired(ctx, 'Installing and checking data plugins');
