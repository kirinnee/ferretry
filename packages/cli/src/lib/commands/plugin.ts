/** `fy plugin …` (§3.6): list, show, on and off are complete; on and off check here and write `config/plugins.yaml` through the kernel. */
import { readConfigText, editConfigText, sameConfigValue } from '@ferretry/std/yaml';
import { z } from 'zod';
import { DaemonRefusal, EXIT, ShellError } from '../errors.ts';
import { renderTable } from '../render.ts';
import type { PluginInventory } from '../world.ts';
import { skeletonSentence, WORK_PLUGINS } from '@ferretry/kernel/contract';
import { KERNEL, PutSchema, readFile, writtenSentence } from './config.ts';
import { optionOn } from '../argv.ts';
import type { RegistryEntry } from '../registry.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';

const count = (list: readonly unknown[] | undefined): number => list?.length ?? 0;

function addsSummary(entry: RegistryEntry): string {
  const actions = entry.manifest.actions;
  const ui = entry.manifest.ui;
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

export const pluginList: ShellVerb = async ctx => {
  const inventory = await (await ctx.deps()).inventory.current();
  const compiled = ctx.surfaces.compiled;
  const rows: string[][] = [];
  for (const entry of ctx.world.registry.plugins) {
    const held = inventory.plugins.find(candidate => candidate.id === entry.id);
    rows.push([
      entry.id,
      entry.manifest.core ? 'core' : 'code',
      held === undefined ? '-' : held.on ? 'on' : 'off',
      entry.manifest.version,
      contractState(inventory, compiled, entry.id),
      addsSummary(entry),
      ctx.graph.dependentsOf(entry.id).join(', ') || '-',
    ]);
  }
  for (const held of inventory.plugins)
    if (compiled[held.id] === undefined)
      rows.push([held.id, 'data', held.on ? 'on' : 'off', '-', 'daemon only', '-', '-']);
  ctx.world.io.out(`${renderTable(['PLUGIN', 'KIND', 'STATE', 'VERSION', 'CONTRACT', 'ADDS', 'NEEDED BY'], rows)}\n`);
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
  const id = ctx.invocation.args[0];
  if (id === undefined) throw new ShellError(`usage: ${ctx.world.identity.binary} plugin show <id>`, EXIT.usage);
  const entry = ctx.world.registry.plugins.find(candidate => candidate.id === id);
  const inventory = await (await ctx.deps()).inventory.current();
  const held = inventory.plugins.find(candidate => candidate.id === id);
  if (entry === undefined) {
    if (held === undefined)
      throw new ShellError(`no plugin "${id}" (see \`${ctx.world.identity.binary} plugin list\`)`);
    ctx.world.io.out(
      `${id}  data plugin, ${held.on ? 'on' : 'off'}\nThis fy has no copy of it; the daemon holds its manifest.\n`,
    );
    return EXIT.ok;
  }
  const manifest = entry.manifest;
  const edges = ctx.graph.edges(id);
  const lines = [
    `${manifest.title} (${id}) ${manifest.version}  ${manifest.core ? 'core' : 'code'} plugin, ${held === undefined ? 'not known to the daemon' : held.on ? 'on' : 'off'}`,
    `contract  ${contractState(inventory, ctx.surfaces.compiled, id)}`,
    `needs     ${names(edges.needs)}`,
    `uses      ${names(edges.uses)}`,
    `needed by ${names(ctx.graph.dependentsOf(id))}`,
    `adds      ${addsSummary(entry)}`,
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

/** `config/plugins.yaml` as this verb reads it: the kernel's own schema (`PluginsYamlSchema`) is what refuses a bad write. */
const PluginsFileSchema = z.looseObject({
  work: z.enum(['on', 'off']).optional(),
  plugins: z.record(z.string(), z.enum(['on', 'off'])).default({}),
});

const PLUGINS_FILE = 'plugins.yaml';

/** `plugins.yaml` after `ids` are turned `to`, editing only the keys that change (comments stay); `undefined` if nothing changes. */
function switchedText(
  ctx: ShellContext,
  existing: string,
  ids: readonly string[],
  to: 'on' | 'off',
): string | undefined {
  const binary = ctx.world.identity.binary;
  const read = readConfigText(existing);
  const parsed = read.ok ? PluginsFileSchema.safeParse(read.read.value ?? {}) : undefined;
  if (parsed?.success !== true)
    throw new ShellError(
      `config/${PLUGINS_FILE} cannot be read as it is; fix it first (\`${binary} config show ${PLUGINS_FILE}\`, then \`${binary} config check\`)`,
    );
  const before = parsed.data;
  let work = before.work;
  const plugins = { ...before.plugins };
  for (const id of ids) {
    if (to === 'on') {
      if (WORK_PLUGINS.includes(id)) work = 'on';
      if (plugins[id] === 'off') plugins[id] = 'on';
    } else if (!(WORK_PLUGINS.includes(id) && work !== 'on')) plugins[id] = 'off';
  }
  const after = { ...before, ...(work === undefined ? {} : { work }), plugins };
  if (sameConfigValue(before, after)) return undefined;
  return editConfigText(existing, after, before, undefined);
}

/** The plugins' titles as a sentence: "Board and Agenda". */
const titleList = (ctx: ShellContext, ids: readonly string[]): string => {
  const titles = ids.map(id => ctx.world.registry.plugins.find(entry => entry.id === id)?.manifest.title ?? id);
  return titles.length < 2
    ? (titles[0] ?? '')
    : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1] ?? ''}`;
};

/**
 * The one write: read `plugins.yaml` and its etag, edit it, `PUT` it (the kernel's person-only, loosening-held route, the
 * way `fy config write` does). A stale etag is read again and tried once more; a refusal (an agent, a bad file) is the
 * kernel's own sentence and means nothing changed.
 */
async function writePlugins(ctx: ShellContext, ids: readonly string[], to: 'on' | 'off'): Promise<number> {
  const { io, identity } = ctx.world;
  for (let attempt = 0; ; attempt += 1) {
    const file = await readFile(ctx, PLUGINS_FILE);
    const text = switchedText(ctx, file.text, ids, to);
    if (text === undefined) {
      io.out(`${titleList(ctx, ids)} ${ids.length === 1 ? 'is' : 'are'} already ${to}.\n`);
      return EXIT.ok;
    }
    try {
      const written = PutSchema.parse(
        await ctx.client(KERNEL).call('PUT /v1/config/file', {
          body: { path: PLUGINS_FILE, text, etag: file.etag },
        }),
      );
      const together =
        to === 'on' && ids.some(id => WORK_PLUGINS.includes(id))
          ? ` ${titleList(ctx, WORK_PLUGINS)} come on together.`
          : '';
      io.out(
        written.outcome === 'applied'
          ? `Turned ${titleList(ctx, ids)} ${to}.${together}\n`
          : `${writtenSentence(written, PLUGINS_FILE, identity.binary)}\n`,
      );
      return EXIT.ok;
    } catch (error) {
      if (!(error instanceof DaemonRefusal) || error.status !== 409) throw error;
      if (attempt > 0)
        throw new ShellError(
          `config/${PLUGINS_FILE} changed twice while it was being written; nothing was changed, run the command again`,
        );
    }
  }
}

/** `fy plugin off <id>` / `on <id>`: the checks a person needs said plainly, then the one write of `config/plugins.yaml`. */
async function switchPlugin(ctx: ShellContext, to: 'on' | 'off'): Promise<number> {
  const binary = ctx.world.identity.binary;
  const id = ctx.invocation.args[0];
  if (id === undefined) throw new ShellError(`usage: ${binary} plugin ${to} <id>`, EXIT.usage);
  const entry = ctx.world.registry.plugins.find(candidate => candidate.id === id);
  if (entry === undefined) throw new ShellError(`no plugin "${id}" in this ${binary} (see \`${binary} plugin list\`)`);
  if (entry.manifest.core)
    throw new ShellError(
      `${entry.manifest.title} is a core piece; core pieces cannot be turned ${to === 'off' ? 'off' : 'on or off'}`,
    );
  const inventory = await (await ctx.deps()).inventory.current();
  const ids = [id];
  const stateOf = (plugin: string): boolean | undefined => inventory.plugins.find(held => held.id === plugin)?.on;
  if (to === 'off') {
    const running = ctx.graph.dependentsOf(id).filter(plugin => stateOf(plugin) === true);
    if (running.length > 0 && !optionOn(ctx.invocation, 'with-dependents'))
      throw new ShellError(
        `${entry.manifest.title} is needed by ${running.join(', ')}; turning it off stops them too. Run \`${binary} plugin off ${id} --with-dependents\` to confirm.`,
      );
    ids.push(...running);
  } else {
    const off = ctx.graph.edges(id).needs.filter(plugin => stateOf(plugin) === false);
    if (off.length > 0 && !optionOn(ctx.invocation, 'with-needs'))
      throw new ShellError(
        `${entry.manifest.title} needs ${off.join(', ')}, which ${off.length === 1 ? 'is' : 'are'} off. Run \`${binary} plugin on ${id} --with-needs\` to turn them on too.`,
      );
    ids.push(...off);
  }
  return writePlugins(ctx, ids, to);
}

/** Data plugins (add, install, check) are not built yet. */
function unwired(ctx: ShellContext, what: string): number {
  ctx.world.io.err(`${skeletonSentence(what)}\n`);
  return EXIT.unavailable;
}

export const pluginOn: ShellVerb = ctx => switchPlugin(ctx, 'on');
export const pluginOff: ShellVerb = ctx => switchPlugin(ctx, 'off');
export const pluginInstall: ShellVerb = async ctx => unwired(ctx, 'Installing and checking data plugins');
