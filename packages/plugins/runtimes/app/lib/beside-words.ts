/**
 * What a runtime's page says when a line of its profile, or of its own settings file, does not count beside its login: one address goes
 * with one key. Names only; the daemon sends no value.
 */
import type { RuntimeView } from '../../contract/index.ts';
import { KEEP_THE_KEY, leavesKey } from '../../contract/left-key.ts';

const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const areUsed = (names: readonly string[]): string => (names.length === 1 ? 'is' : 'are');

const them = (names: readonly string[]): string => (names.length === 1 ? 'it' : 'them');

const wayToGateway = (leftOut: readonly string[]): string =>
  leavesKey(leftOut) ? KEEP_THE_KEY : 'To use a gateway, set the address on the login.';

/** What of the profile is not used with this login, and why; absent when all of it is. Said where a ferret starts on it, too. */
export function leftOutSentence({ beside }: Pick<RuntimeView, 'beside'>): string | undefined {
  if (beside === undefined || beside.leftOut.length === 0) return undefined;
  const { place } = beside;
  // The flag brings a whole settings document, which nobody reads apart: all of it goes, a theme and a hook, too.
  const leftOut = beside.leftOut.map(name => (name === '--settings' ? '--settings (everything in it)' : name));
  if (place === 'nobody')
    return `Nobody is signed in to this login, and an account goes to its maker only, so ${listed(leftOut)} of this profile ${areUsed(leftOut)} not used. ${wayToGateway(leftOut)}`;
  return place === 'signed-in'
    ? `A signed-in login goes to its maker only, so ${listed(leftOut)} of this profile ${areUsed(leftOut)} not used. ${wayToGateway(leftOut)}`
    : `This login has its own address, so ${listed(leftOut)} of this profile ${areUsed(leftOut)} not used with it.`;
}

/** Every sentence of a runtime's page; none when everything counts. */
export function besideSentences(runtime: Pick<RuntimeView, 'beside'>): readonly string[] {
  const left = leftOutSentence(runtime);
  const { takenOut = [], kept = [], copy, waits } = runtime.beside ?? {};
  return [
    ...(left === undefined ? [] : [left]),
    ...(waits === undefined
      ? []
      : [
          "A change of this runtime's settings waits: a window of it is open. Close it; the change counts from the next start.",
        ]),
    ...(takenOut.length === 0
      ? []
      : [
          `${listed(takenOut)} stood in this runtime's own settings file. Ferretry took ${them(takenOut)} out: this login does not go there.${copy === undefined ? '' : ` The file as it was is kept at ${copy}`}`,
        ]),
    ...(kept.length === 0
      ? []
      : [
          `${listed(kept)} ${kept.length === 1 ? 'stands' : 'stand'} in this runtime's own settings file and not in its profile. If you did not put ${them(kept)} there, take ${them(kept)} out of that file.`,
        ]),
  ];
}
