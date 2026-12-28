/**
 * `fy setting find|show|set`: the settings a person can ask a ferret for in plain words, from the one list the app reads
 * too (`ui.settables` of the manifests this `fy` is built with, `facts.ts`). Needs no daemon.
 *
 * A device's setting lives in the app on that device, so NOTHING IS CHANGED HERE: `set` checks the words and says so. The
 * chat finds the same command in the ferret's transcript and draws the card the person presses (Conversation's
 * `fy-commands.ts`). A mistake exits 2 and draws no card.
 */
import {
  allowedValues,
  changeLabel,
  readSettingRequests,
  type SettableDecl,
  type SettingRequest,
} from '@ferretry/kernel/manifest';
import { inPane } from '../credential.ts';
import { EXIT, ShellError } from '../errors.ts';
import type { CommandRegistry } from '../registry.ts';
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

const describe = (decl: SettableDecl): string =>
  [
    `${decl.name}: ${decl.title}. Takes ${allowedValues(decl)}. Kept in the app, on each device by itself.`,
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
  world.io.out(`${found.map(describe).join('\n')}\nTo ask the person: ${bin} setting set <name> <value>\n`);
  return EXIT.ok;
};

export const settingShow: ShellVerb = async ({ world, invocation }) => {
  const all = settablesOf(world.registry);
  const name = invocation.args[0];
  const decl = all.find(each => each.name === name);
  if (decl === undefined)
    throw new ShellError(
      `there is no setting "${name ?? ''}"; there are ${all.map(each => each.name).join(', ')}`,
      EXIT.usage,
    );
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

export const settingSet: ShellVerb = async ({ world, invocation }) => {
  const read = readSettingRequests(invocation.raw ?? invocation.args, settablesOf(world.registry));
  if (!read.ok) throw new ShellError(`nothing is asked: ${read.problem}`, EXIT.usage);
  if (!inPane(world.environment)) {
    world.io.err(
      `nothing is changed: ${read.requests.map(({ decl }) => decl.title).join(', ')} is kept in the app on each device. Change it there in Settings, or ask a ferret in its chat.\n`,
    );
    return EXIT.failure;
  }
  world.io.out(`${askedText(read.requests)}\n`);
  return EXIT.ok;
};
