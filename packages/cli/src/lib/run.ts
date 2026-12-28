/**
 * The router: one `fy` invocation, from argv to an exit code. The shell holds no feature: it resolves a verb line
 * against the manifests' declarations, opens the guarded client, and hands the plugin's own `cli` half the call.
 */
import type { VerbHandler } from '@ferretry/kernel/manifest';
import { declaredSwitches, flagNames, optionOn, parseArgs } from './argv.ts';
import { runAddedCommand } from './added-commands.ts';
import { goneWord } from './gone-words.ts';
import { renamedPointer } from './renamed-verbs.ts';
import { type ClientDeps, type Surfaces, surfacesOf } from './client.ts';
import { actsOnlyAsFerret, AS_OWNER_NOTE, FERRET_ONLY_REFUSAL, inPane, paneCredential } from './credential.ts';
import { leadingFlags } from './entry/leading.ts';
import { EXIT, reportFailure, ShellError } from './errors.ts';
import { pausedSentence } from './guard.ts';
import { lazyClient } from './lazy-client.ts';
import { undeclaredOption } from './option-guard.ts';
import { declaredEnvironment, pluginEnvironment } from './plugin-env.ts';
import { buildPluginGraph } from './plugin-graph.ts';
import type { ShellContext, ShellVerb } from './shell-context.ts';
import { renderGroupHelp, renderRootHelp, renderVerbHelp, usageLine, verbsUnder } from './help.ts';
import { forwardNewToLink } from './forwards.ts';
import { helpTable, leaveOut, offAmong } from './unsaid-plugins.ts';
import { buildVerbTable, expandAlias, resolveVerb, type VerbEntry, type VerbTable } from './verbs.ts';
import type { IDaemonPrompt } from './update/machine.ts';
import type { CliWorld } from './world.ts';

/** The verbs that still work beside a folder of an older Ferretry: they end its service or only read, and never connect or start one. */
const WORKS_BESIDE_AN_OLDER_HOME: ReadonlySet<string> = new Set([
  'daemon stop',
  'daemon uninstall',
  'daemon which',
  'daemon logs',
]);

/**
 * The shell's own verb lines and the loaders of their handlers. The line is the key, exactly as `shellVerbLines`
 * (verbs.ts) spells it. Each handler is imported only when its verb runs: the shell's verbs reach the daemon controller,
 * the config files and the kernel's contracts, and a `fy send` must not evaluate any of them.
 */
const SHELL_HANDLERS: Readonly<Record<string, () => Promise<ShellVerb>>> = {
  'plugin list': async () => (await import('./commands/plugin.ts')).pluginList,
  'plugin show': async () => (await import('./commands/plugin.ts')).pluginShow,
  'plugin on': async () => (await import('./commands/plugin.ts')).pluginOn,
  'plugin off': async () => (await import('./commands/plugin.ts')).pluginOff,
  'plugin add': async () => (await import('./commands/plugin.ts')).pluginInstall,
  'plugin remove': async () => (await import('./commands/plugin.ts')).pluginInstall,
  'plugin check': async () => (await import('./commands/plugin.ts')).pluginInstall,
  words: async () => (await import('./commands/words.ts')).wordsVerb,
  purge: async () => (await import('./commands/purge.ts')).purgeVerb,
  doctor: async () => (await import('./commands/doctor.ts')).doctorVerb,
  'config check': async () => (await import('./commands/config.ts')).configCheckVerb,
  'config path': async () => (await import('./commands/config.ts')).configPathVerb,
  'config schema': async () => (await import('./commands/config.ts')).configSchemaVerb,
  'config status': async () => (await import('./commands/config.ts')).configStatusVerb,
  'config show': async () => (await import('./commands/config.ts')).configShowVerb,
  'config write': async () => (await import('./commands/config.ts')).configWriteVerb,
  'config confirm': async () => (await import('./commands/config.ts')).configConfirmVerb,
  'config discard': async () => (await import('./commands/config.ts')).configDiscardVerb,
  'config guide': async () => (await import('./commands/config.ts')).configGuideVerb,
  'setting find': async () => (await import('./commands/setting.ts')).settingFind,
  'setting show': async () => (await import('./commands/setting.ts')).settingShow,
  'setting set': async () => (await import('./commands/setting.ts')).settingSet,
  'daemon status': async () => (await import('./commands/daemon.ts')).daemonStatus,
  'daemon start': async () => (await import('./commands/daemon.ts')).daemonStart,
  'daemon stop': async () => (await import('./commands/daemon.ts')).daemonStop,
  'daemon restart': async () => (await import('./commands/daemon.ts')).daemonRestart,
  'daemon install': async () => (await import('./commands/daemon.ts')).daemonInstall,
  'daemon uninstall': async () => (await import('./commands/daemon.ts')).daemonUninstall,
  'daemon logs': async () => (await import('./commands/daemon.ts')).daemonLogs,
  'daemon which': async () => (await import('./commands/daemon.ts')).daemonWhich,
  'daemon reset': async () => (await import('./commands/daemon.ts')).daemonReset,
  'daemon name': async () => (await import('./commands/daemon-name.ts')).daemonName,
  'daemon simple': async () => (await import('./commands/daemon-simple.ts')).daemonSimple,
  ask: async () => (await import('./commands/ask.ts')).askVerb,
  machine: async () => (await import('./commands/machine.ts')).machineShowVerb,
  'machine set': async () => (await import('./commands/machine.ts')).machineSetVerb,
  'machine install': async () => (await import('./commands/machine.ts')).machineInstallVerb,
  'machine export': async () => (await import('./commands/machine.ts')).machineExportVerb,
  'machine clone': async () => (await import('./commands/machine.ts')).machineCloneVerb,
  setup: async () => (await import('./commands/setup.ts')).setupVerb,
  update: async () => (await import('./commands/update.ts')).updateVerb,
  statusline: async () => (await import('./commands/statusline.ts')).statuslineVerb,
};

/**
 * Whether the words after a verb ask for its help: `--help` or `-h` anywhere before `--`, with or without a value
 * the option parser would have taken for it. Asked before anything connects or any handler runs.
 */
function asksForHelp(tokens: readonly string[]): boolean {
  for (const token of tokens) {
    if (token === '--') return false;
    if (token === '--help' || token === '-h') return true;
  }
  return false;
}

type Unknown = Extract<ReturnType<typeof resolveVerb>, { kind: 'unknown' }>;
type Subverb = Extract<ReturnType<typeof resolveVerb>, { kind: 'subverb' }>;

/** What a help request resolved to: text to print, or the words that name nothing. */
type HelpRequest =
  | { readonly kind: 'text'; readonly text: (binary: string) => string }
  | { readonly kind: 'root' }
  | { readonly kind: 'unknown'; readonly resolution: Unknown };

/**
 * `fy help [verb ...]` and `fy <group> --help`: help for words that are a verb or the first words of several (a group).
 * Anything else falls through to the ordinary dispatch, which owns the unknown-verb sentence.
 */
function helpRequest(table: VerbTable, tokens: readonly string[]): HelpRequest | undefined {
  const viaHelp = tokens[0] === 'help' && !table.entries.some(entry => entry.words[0] === 'help');
  const words = viaHelp ? tokens.slice(1) : tokens;
  if (!viaHelp && !asksForHelp(tokens)) return undefined;
  const leading: string[] = [];
  for (const word of words) {
    if (word.startsWith('-')) break;
    leading.push(word);
  }
  if (leading.length === 0) return viaHelp ? { kind: 'root' } : undefined;
  const resolution = resolveVerb(table, leading);
  // A bare group that declares a default resolves to that sub-verb, but its help is the group's: the list of its verbs.
  if (
    resolution.kind === 'verb' &&
    resolution.entry.words.length > leading.length &&
    verbsUnder(table, leading).length > 0
  )
    return { kind: 'text', text: binary => renderGroupHelp(binary, leading, table) };
  if (resolution.kind === 'verb') {
    // A verb's own `--help` is answered after alias expansion, below; `fy help <verb>` answers it here.
    if (!viaHelp) return undefined;
    const { entry } = resolution;
    return { kind: 'text', text: binary => renderVerbHelp(binary, entry, table) };
  }
  if (verbsUnder(table, leading).length > 0)
    return { kind: 'text', text: binary => renderGroupHelp(binary, leading, table) };
  if (!viaHelp) return undefined;
  // A run that leads into a group but names nothing in it (`help agenda bogus`) is as unknown as a first word nothing owns.
  const nearby = table.entries.filter(entry => entry.words[0] === leading[0]);
  const unknown: Unknown = resolution.kind === 'unknown' ? resolution : { kind: 'unknown', typed: leading, nearby };
  return { kind: 'unknown', resolution: unknown };
}

/** A known verb with sub-verbs and a word where its sub-verb belongs that is none of them (or no word at all). */
function subverbRefusal(world: CliWorld, resolved: Subverb): number {
  const { io, identity } = world;
  const renamed = renamedPointer(identity.binary, [
    ...resolved.parent.words,
    ...(resolved.word === undefined ? [] : [resolved.word]),
  ]);
  if (renamed !== undefined) {
    io.err(`${renamed}\n`);
    return EXIT.usage;
  }
  const parent = resolved.parent.words.join(' ');
  const subs = resolved.subverbs.map(each => `  ${identity.binary} ${each.words.join(' ')}`);
  const said =
    resolved.word === undefined
      ? `${identity.binary}: ${parent} needs a sub-verb:`
      : `${identity.binary}: "${resolved.word}" is not a sub-verb of ${parent}${
          resolved.didYouMean === undefined
            ? ''
            : ` (did you mean "${resolved.didYouMean.words.join(' ')}"? to use "${resolved.word}" as words, put it after --)`
        }; its sub-verbs are:`;
  io.err(`${said}\n${subs.join('\n')}\n`);
  return EXIT.usage;
}

/**
 * The plugin whose absence took these verbs out of a list: the one every one of them stands or falls with (the plugin it speaks of, else its
 * owner: Asks lends the Agenda most of its verbs, and only the Agenda can be off), else the owner of the first. A verb
 * of Work that only speaks of Loops stays with Work's group while Work is on, so a whole group that is gone is gone with its owner.
 */
function goneWith(
  verbs: readonly { readonly owner: string; readonly withPlugin?: string | undefined }[],
): string | undefined {
  const [first] = verbs;
  if (first === undefined) return undefined;
  const stands = first.withPlugin ?? first.owner;
  return verbs.every(verb => (verb.withPlugin ?? verb.owner) === stands) ? stands : first.owner;
}

/** The plugin the words in a help request name a verb of, when they do (the list left it out because that plugin is off). */
function whatIsOffAmong(table: VerbTable, words: readonly string[]): string | undefined {
  const typed = words.filter(word => !word.startsWith('-'));
  if (typed.length === 0) return undefined;
  return goneWith(table.entries.filter(entry => typed.every((word, at) => entry.words[at] === word)));
}

function unknownVerb(world: CliWorld, resolved: Unknown): number {
  const { io, identity } = world;
  const renamed = renamedPointer(identity.binary, resolved.typed);
  if (renamed !== undefined) {
    io.err(`${renamed}\n`);
    return EXIT.usage;
  }
  const typed = resolved.typed.join(' ');
  const near = resolved.nearby.map(entry => `  ${identity.binary} ${entry.words.join(' ')}`);
  io.err(
    `${identity.binary}: unknown verb "${typed}"${near.length > 0 ? `; did you mean:\n${near.join('\n')}` : `; see \`${identity.binary} --help\``}\n`,
  );
  return EXIT.usage;
}

/** `argv` excludes the runtime and script. Returns the exit code; never throws. */
export async function runFy(argv: readonly string[], world: CliWorld): Promise<number> {
  const { io, identity } = world;
  try {
    return await dispatch(argv, world);
  } catch (error) {
    return reportFailure(error, io, identity.binary);
  }
}

/**
 * The one early look, shared by every path that can connect to or start a daemon: when the folder of an older Ferretry stands here,
 * says so with the way back and returns the exit code; `undefined` when this `fy` may go on. A `daemon ...` verb acts on THIS
 * computer whatever FY_URL says (`actsHere`); any other verb talks to the daemon FY_URL names, and when that is another computer the
 * folder here is none of its business (see `foreignHome`).
 */
async function sayWhenBesideAnOlderHome(world: CliWorld, actsHere: boolean): Promise<number | undefined> {
  const foreign = await world.foreignHome?.({ actsHere });
  if (foreign === undefined) return undefined;
  world.io.err(`${foreign}\n`);
  return EXIT.failure;
}

async function dispatch(argv: readonly string[], world: CliWorld): Promise<number> {
  const { io, identity } = world;
  const leading = leadingFlags(argv);
  if (typeof leading === 'string') {
    io.err(`unknown option ${leading}; try \`${identity.binary} --help\`\n`);
    return EXIT.usage;
  }
  if (leading.version) {
    io.out(`${identity.version}\n`);
    return EXIT.ok;
  }
  // Built after the version answer: `fy --version` needs neither.
  const table = buildVerbTable(world.registry);
  const surfaces = surfacesOf(world.registry);
  if (leading.help || leading.rest.length === 0) {
    const listed = await helpTable(table, world, leading.asOwner);
    io.out(`${renderRootHelp(identity.binary, listed, { ...surfaces.titles })}\n`);
    return EXIT.ok;
  }
  // A word that is gone is refused with the whole new command, before anything is resolved or sent.
  const gone = goneWord(identity.binary, leading.rest, words =>
    table.entries.some(
      entry => entry.words.length === words.length && words.every((word, at) => entry.words[at] === word),
    ),
  );
  if (gone !== undefined) {
    io.err(`${gone}\n`);
    return EXIT.usage;
  }
  if (/^x-[a-z][a-z0-9-]{0,39}$/u.test(leading.rest[0] ?? '')) {
    // An added command asks the daemon for its list first: the same early look as every other verb that connects.
    const beside = await sayWhenBesideAnOlderHome(world, false);
    if (beside !== undefined) return beside;
    return await runAddedCommand(leading.rest, world, leading.asOwner, surfaces);
  }
  if (helpRequest(table, leading.rest) !== undefined) {
    const listed = await helpTable(table, world, leading.asOwner);
    // Words that name only what is not listed here are as unknown as words nothing owns.
    const asked = helpRequest(listed, leading.rest) ?? {
      kind: 'unknown',
      resolution: { kind: 'unknown', typed: leading.rest.filter(word => !word.startsWith('-')), nearby: [] },
    };
    if (asked.kind === 'unknown') {
      const gone = whatIsOffAmong(table, leading.rest);
      if (gone !== undefined) {
        io.err(`${offSentence(world, surfaces, gone)}\n`);
        return EXIT.unavailable;
      }
      return unknownVerb(world, asked.resolution);
    }
    io.out(
      `${asked.kind === 'root' ? renderRootHelp(identity.binary, listed, { ...surfaces.titles }) : asked.text(identity.binary)}\n`,
    );
    return EXIT.ok;
  }

  let tokens = leading.rest;
  let resolved = resolveVerb(table, tokens);
  for (let hops = 0; resolved.kind === 'verb' && resolved.entry.alias !== undefined; hops += 1) {
    if (hops >= 4) throw new ShellError(`the alias "${resolved.entry.line}" runs another alias too many times`);
    // A hidden alias is an old spelling: it runs, and says on stderr what replaced it.
    if (resolved.entry.hidden === true && resolved.entry.quiet !== true)
      io.err(`\`${identity.binary} ${resolved.entry.line}\` is now \`${identity.binary} ${resolved.entry.alias}\`\n`);
    tokens = expandAlias(resolved.entry, resolved.rest) ?? tokens;
    resolved = resolveVerb(table, tokens);
  }
  // `fy new --continue [words]` / `--since` is `fy link …`: the one verb the person meant runs, with its own sentences.
  if (resolved.kind === 'verb') {
    const forward = forwardNewToLink(resolved.entry, resolved.rest, identity.binary);
    if (forward?.kind === 'refused') {
      io.err(`${forward.message}\n`);
      return EXIT.usage;
    }
    if (forward?.kind === 'forward') resolved = resolveVerb(table, forward.tokens);
  }
  if (resolved.kind === 'unknown') {
    // The bare word of a group that is gone with its plugin says that it is off, as its help does. A word no verb starts with asks the daemon nothing.
    const gone = whatIsOffAmong(table, tokens);
    if (gone !== undefined && whatIsOffAmong(await helpTable(table, world, leading.asOwner), tokens) === undefined) {
      io.err(`${offSentence(world, surfaces, gone)}\n`);
      return EXIT.unavailable;
    }
    return unknownVerb(world, resolved);
  }

  if (resolved.kind === 'subverb') {
    // A group whose every sub-verb belongs to a plugin that is off is off, not a list to choose from.
    const listed = await helpTable(table, world, leading.asOwner);
    const shown = resolved.subverbs.filter(sub =>
      listed.entries.some(each => each.line === sub.line && each.owner === sub.owner),
    );
    const [first] = resolved.subverbs;
    if (shown.length === 0 && first !== undefined) {
      io.err(`${offSentence(world, surfaces, goneWith(resolved.subverbs) ?? first.owner)}\n`);
      return EXIT.unavailable;
    }
    return subverbRefusal(world, { ...resolved, subverbs: shown });
  }

  const { entry } = resolved;
  if (asksForHelp(resolved.rest)) {
    // One verb's own help asks for what it speaks of, not for its owner: it lists no verbs, and it never reads the inventory for a verb of no plugin.
    const listed = await helpTable(table, world, leading.asOwner, false);
    const here = listed.entries.find(each => each.line === entry.line && each.owner === entry.owner);
    if (here === undefined) {
      io.err(`${offSentence(world, surfaces, entry.withPlugin ?? entry.owner)}\n`);
      return EXIT.unavailable;
    }
    io.out(`${renderVerbHelp(identity.binary, here, listed)}\n`);
    return EXIT.ok;
  }
  // A home of an older Ferretry is looked at ONCE, before anything connects, starts a daemon or touches a service: the verbs that
  // end version 4's service (stop, uninstall) and the ones that only read (which, logs) go on; everything else says why and how to go back.
  if (!WORKS_BESIDE_AN_OLDER_HOME.has(entry.line)) {
    const beside = await sayWhenBesideAnOlderHome(world, entry.words[0] === 'daemon');
    if (beside !== undefined) return beside;
  }
  let invocation = parseArgs(resolved.rest, declaredSwitches(entry.options));
  // An option the verb does not declare is refused here, before anything connects or runs: a verb reads only the names
  // it knows, so an undeclared one (`restart --outdated --dry-run`) would otherwise be dropped without a word.
  const stray = undeclaredOption(entry.owner, entry.line, entry.options, invocation);
  if (stray !== undefined) {
    const verbLine = entry.words.join(' ');
    io.err(
      `${identity.binary}: unknown option ${stray} for "${verbLine}"; see \`${identity.binary} ${verbLine} --help\`\n`,
    );
    return EXIT.usage;
  }
  const lacking = missingRequiredOption(entry, invocation);
  if (lacking !== undefined) {
    io.err(`error: required option '${lacking.flag}' not specified\n${usageLine(identity.binary, entry)}\n`);
    return EXIT.failure;
  }

  // A verb that acts only as its ferret needs that ferret's `fys_` credential, and without one it says so and sends nothing.
  const ferretBearer = actsOnlyAsFerret(entry.line) ? paneCredential(world.environment) : undefined;
  if (actsOnlyAsFerret(entry.line) && ferretBearer === undefined) {
    io.err(`${FERRET_ONLY_REFUSAL(identity.binary, entry.line)}\n`);
    return EXIT.usage;
  }

  let opened: Promise<ClientDeps> | undefined;
  const deps = (): Promise<ClientDeps> => {
    opened ??= (async () => {
      if (ferretBearer === undefined && leading.asOwner && inPane(world.environment))
        io.err(`${identity.binary}: ${AS_OWNER_NOTE}\n`);
      const connection = await world.connect(
        ferretBearer === undefined ? { asOwner: leading.asOwner } : { asOwner: false, ferretBearer },
      );
      return {
        transport: connection.transport,
        inventory: connection.inventory,
        surfaces,
        inPane: inPane(world.environment),
        binary: identity.binary,
      };
    })();
    return opened;
  };

  const given = (entry.options ?? []).filter(option =>
    flagNames(option.flag).some(name => invocation.options[name] !== undefined),
  );
  const off = await offAmong([{ ...entry, options: given }], async () => (await deps()).inventory);
  if (entry.withPlugin !== undefined && off.has(entry.withPlugin)) {
    io.err(`${offSentence(world, surfaces, entry.withPlugin)}\n`);
    return EXIT.unavailable;
  }
  const kept = leaveOut(entry, invocation, off);
  for (const plugin of new Set(kept.left.map(each => each.plugin))) {
    const { spokenAsMany } = await import('@ferretry/kernel/contract');
    const names = kept.left.filter(each => each.plugin === plugin).map(each => `--${each.name}`);
    io.err(
      `${surfaces.titles[plugin] ?? plugin} ${spokenAsMany(plugin) ? 'are' : 'is'} off, so ${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} left out.\n`,
    );
  }
  invocation = kept.invocation;

  if (entry.owner === 'shell') {
    const handler = await SHELL_HANDLERS[entry.line]?.();
    if (handler === undefined) throw new ShellError(`${identity.binary} has no handler for "${entry.line}"`);
    const context: ShellContext = {
      world,
      invocation,
      table,
      surfaces,
      graph: buildPluginGraph(world.registry),
      deps,
      runVerb: words => dispatch(words, world),
      client: caller => lazyClient(deps, caller, surfaces, inPane(world.environment)),
    };
    return await handler(context);
  }
  return await runPluginVerb(world, entry, { ...invocation, words: resolved.rest }, deps, surfaces);
}

/** What a command answers that speaks of a plugin which is off here. */
const offSentence = (world: CliWorld, surfaces: Surfaces, plugin: string): string =>
  pausedSentence(
    { ok: false, reason: 'off' },
    surfaces.titles[plugin] ?? plugin,
    plugin,
    world.identity.binary,
    inPane(world.environment),
  );

/** The first option the verb declares required that the words do not carry, by any of its spellings (`-s, --scope <scope>`). */
function missingRequiredOption(
  entry: VerbEntry,
  invocation: ReturnType<typeof parseArgs>,
): { readonly flag: string } | undefined {
  return (entry.options ?? []).find(option => {
    if (option.required !== true) return false;
    const names = option.flag
      .split(/[|,]/u)
      .map(part => (part.trim().split(/\s+/u)[0] ?? '').replace(/^-{1,2}/u, ''))
      .filter(name => name !== '');
    return !names.some(name => invocation.options[name] !== undefined);
  });
}

/** A yes/no at the terminal: only a typed yes is one. A question that does not say how to answer gets the usual ending. */
async function saidYes(prompt: IDaemonPrompt, question: string): Promise<boolean> {
  const answer = await prompt.ask(question.endsWith('[y/N]') ? question : `${question} [y/N]`);
  return ['y', 'yes'].includes(answer.trim().toLowerCase());
}

async function runPluginVerb(
  world: CliWorld,
  entry: VerbEntry,
  invocation: ReturnType<typeof parseArgs>,
  deps: () => Promise<ClientDeps>,
  surfaces: Surfaces,
): Promise<number> {
  const { io, identity } = world;
  const plugin = world.registry.plugins.find(candidate => candidate.id === entry.owner);
  if (plugin === undefined) throw new ShellError(`no plugin "${entry.owner}" declares "${entry.line}"`);
  const [half, manifest] = await Promise.all([plugin.load(), plugin.manifest()]);
  if (half.skeleton === true || half.build === undefined) {
    const { skeletonSentence } = await import('@ferretry/kernel/contract');
    io.err(`${half.instead ?? skeletonSentence(plugin.facts.title)}\n`);
    return EXIT.unavailable;
  }
  // Asked only where a person sees the question and can answer: a terminal on all three streams, no `--json` (a program reads
  // that), and never a ferret's own pane, which would wait for ever. Anywhere else a verb is told so and refuses.
  const attended =
    io.isTty && world.stderrIsTty !== false && !optionOn(invocation, 'json') && !inPane(world.environment);
  const prompt = attended ? world.prompt : undefined;
  const built = half.build({
    manifest,
    // The client opens lazily: a verb that never calls the daemon never reads a credential.
    client: lazyClient(deps, plugin.id, surfaces, inPane(world.environment)),
    io,
    // The whole context, for every half (lead ruling): a facility left out fails the verb that needs it in the real binary.
    pluginOff: async id => (await (await deps()).inventory.current()).plugins.some(each => each.id === id && !each.on),
    clock: world.host.clock,
    sleep: (delay, signal) => world.host.sleep(delay, signal),
    readText: (path, limitBytes) => world.host.readText(path, limitBytes),
    readBytes: path => world.host.readBytes(path),
    exists: path => world.host.exists(path),
    stdin: () => world.host.stdin(),
    ...(prompt === undefined
      ? {}
      : { prompt: question => prompt.ask(question), confirm: question => saidYes(prompt, question) }),
    ...(world.promptHidden === undefined ? {} : { promptHidden: world.promptHidden }),
    env: pluginEnvironment(world.environment, world.host.cwd()),
    readEnvironment: names => declaredEnvironment(world.environment, plugin.facts.cliEnvReads, names),
    ownState: world.host.ownState(manifest),
  });
  const handler = (built.verbs as Readonly<Record<string, VerbHandler | undefined>>)[entry.line];
  if (handler === undefined)
    throw new ShellError(
      `${plugin.facts.title} declares "${entry.line}" but its ${identity.binary} half implements none`,
    );
  return await handler(invocation);
}
