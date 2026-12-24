/**
 * `fy setting find|show|set`: the settings a person can ask a ferret for in plain words, from the one list the app reads
 * too (`ui.settables` of the manifests this `fy` is built with, `facts.ts`).
 *
 * A DEVICE'S setting lives in the app on that device, so nothing is changed here and no daemon is asked: `set` checks the
 * words and says so. The chat finds the same command in the ferret's transcript and draws the card the person presses
 * (Conversation's `fy-commands.ts`). A COMPUTER'S setting is a key of a configuration file: `set` writes it through the
 * daemon (`setting-door.ts`), and the first lines it prints say what was there before, for the card and its Undo. A mistake
 * exits 2 and draws no card.
 */
import {
  allowedValues,
  changeLabel,
  readSettingRequests,
  type SettableDecl,
  settingAnswerLine,
  settingMark,
  type SettingRequest,
  valueLabel,
} from '@ferretry/kernel/manifest';
import { inPane } from '../credential.ts';
import { EXIT, ShellError } from '../errors.ts';
import type { CommandRegistry } from '../registry.ts';
import { readSetting, type SettingsWritten, writeSettings } from '../setting-door.ts';
import type { ShellVerb } from '../shell-context.ts';

/** Every declared setting, in the order the plugins start. */
export const settablesOf = (registry: CommandRegistry): readonly SettableDecl[] =>
  [registry.kernel, ...registry.plugins].flatMap(entry => entry.facts.settables ?? []);

/** Words that say nothing about WHICH setting is meant. */
const FILLER = new Set([
  'a',
  'an',
  'at',
  'in',
  'is',
  'it',
  'me',
  'my',
  'of',
  'on',
  'please',
  'put',
  'the',
  'to',
  'too',
]);

/** How many of the person's words this setting answers to: its name, its title and the words it is said by. */
const fit = (decl: SettableDecl, asked: readonly string[]): number => {
  const known = [decl.name, ...decl.name.split(/[.-]/u), ...decl.title.split(' '), ...decl.says].map(word =>
    word.toLowerCase(),
  );
  return asked.filter(word => known.some(each => each === word || (word.length > 3 && each.startsWith(word)))).length;
};

/** The settings that fit the words, the best first; every setting when there are no words. */
export const findSettings = (settables: readonly SettableDecl[], words: readonly string[]): readonly SettableDecl[] => {
  const asked = words
    .flatMap(word => word.toLowerCase().split(/[^a-z0-9.-]+/u))
    .filter(word => word !== '' && !FILLER.has(word));
  if (asked.length === 0) return settables;
  return settables
    .map(decl => ({ decl, score: fit(decl, asked) }))
    .filter(each => each.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(each => each.decl);
};

const placeOf = (decl: SettableDecl): string =>
  decl.stored === undefined
    ? 'Kept in the app, on each device by itself.'
    : `Kept on the computer, in ${decl.stored.file}.`;

const describe = (decl: SettableDecl): string =>
  [
    `${decl.name}: ${decl.title}. Takes ${allowedValues(decl)}. ${placeOf(decl)}`,
    ...(decl.note === undefined ? [] : [`  ${decl.note}`]),
  ].join('\n');

export const settingFind: ShellVerb = async ({ world, invocation }) => {
  const bin = world.identity.binary;
  const all = settablesOf(world.registry);
  const found = findSettings(all, invocation.args);
  if (found.length === 0) {
    world.io.err(
      `no setting fits "${invocation.args.join(' ')}". There are: ${all.map(decl => decl.name).join(', ')}. Other settings are files: ${bin} config guide\n`,
    );
    return EXIT.failure;
  }
  world.io.out(`${found.map(describe).join('\n')}\nTo change one: ${bin} setting set <name> <value>\n`);
  return EXIT.ok;
};

export const settingShow: ShellVerb = async ctx => {
  const { world, invocation } = ctx;
  const all = settablesOf(world.registry);
  const name = invocation.args[0];
  const decl = all.find(each => each.name === name);
  if (decl === undefined)
    throw new ShellError(
      `there is no setting "${name ?? ''}"; there are ${all.map(each => each.name).join(', ')}`,
      EXIT.usage,
    );
  if (decl.stored !== undefined) {
    const now = await readSetting(ctx, decl);
    const held = now.state === 'pending' ? ' (a change of this file waits for the owner)' : '';
    const words =
      now.value !== undefined
        ? valueLabel(decl, now.value)
        : now.absent
          ? 'not set'
          : 'something this command can not read';
    world.io.out(`${describe(decl)}\n  Now${held}: ${words}\n`);
    return EXIT.ok;
  }
  world.io.out(
    `${describe(decl)}\n  Its value now is on the device: ${world.identity.binary} can not read it. Say what you want changed ("slower"), not from what.\n`,
  );
  return EXIT.ok;
};

/** What a ferret is told: that nothing changed, what the card asks, and what the setting does not reach. */
const askedText = (requests: readonly SettingRequest[]): string => {
  const notes = [...new Set(requests.flatMap(({ decl }) => (decl.note === undefined ? [] : [decl.note])))];
  return [
    'Nothing is changed yet. The person sees this in the chat with a button, and presses it on the device they want it on:',
    ...requests.map(request => `  ${changeLabel(request)}`),
    ...notes,
    'Tell them to press the button in the chat. Do not say it is done.',
  ].join('\n');
};

/** What was done to the computer's settings, and for a ferret what to tell the person and the lines its chat reads. */
const writtenText = ({ outcome, settings }: SettingsWritten, chat: boolean, bin: string): string => {
  const lines = settings.map(({ decl, before, value }) => {
    if (outcome === 'already') return `  ${decl.title}: ${valueLabel(decl, value)}`;
    if (decl.value.kind === 'text') return `  ${decl.title}: the new text`;
    const old = before.value === undefined ? 'not set' : valueLabel(decl, before.value);
    return `  ${decl.title}: ${old} → ${valueLabel(decl, value)}`;
  });
  if (outcome === 'already') return ['Nothing is changed: it is so already.', ...lines].join('\n');
  const notes = [...new Set(settings.flatMap(({ decl }) => (decl.note === undefined ? [] : [decl.note])))];
  const file = settings[0]?.decl.stored?.file ?? '';
  const [head, person, ferret] =
    outcome === 'applied'
      ? [
          'Changed, and in effect on this computer:',
          [],
          'The person sees it in the chat with a button to undo it. Tell them what changed.',
        ]
      : [
          'Saved, but it waits for the owner, because it allows more than before. The old value is in effect until then:',
          [`Allow it: ${bin} config confirm ${file}`],
          'Tell them it waits for them. Do not say it is done.',
        ];
  if (!chat) return [head, ...lines, ...notes, ...person].join('\n');
  const answers = settings.map(({ decl, before, value }) =>
    settingAnswerLine({
      name: decl.name,
      old: before.absent ? null : (before.value ?? null),
      ...(decl.value.kind === 'text' ? { mark: settingMark(value) } : { value }),
    }),
  );
  return [...answers, head, ...lines, ...notes, ferret].join('\n');
};

export const settingSet: ShellVerb = async ctx => {
  const { world, invocation } = ctx;
  const read = readSettingRequests(invocation.raw ?? invocation.args, settablesOf(world.registry));
  if (!read.ok) throw new ShellError(`nothing is asked: ${read.problem}`, EXIT.usage);
  const places = new Set(read.requests.map(({ decl }) => decl.stored?.file));
  if (places.size > 1)
    throw new ShellError(
      `nothing is asked: ${read.requests.map(({ decl }) => decl.name).join(' and ')} are kept in different places; use one command for each`,
      EXIT.usage,
    );
  const [file] = places;
  if (file !== undefined) {
    const written = await writeSettings(ctx, file, read.requests);
    world.io.out(`${writtenText(written, inPane(world.environment), world.identity.binary)}\n`);
    return EXIT.ok;
  }
  if (!inPane(world.environment)) {
    world.io.err(
      `nothing is changed: ${read.requests.map(({ decl }) => decl.title).join(', ')} is kept in the app on each device. Change it there in Settings, or ask a ferret in its chat.\n`,
    );
    return EXIT.failure;
  }
  world.io.out(`${askedText(read.requests)}\n`);
  return EXIT.ok;
};
