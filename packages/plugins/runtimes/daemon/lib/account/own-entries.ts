/**
 * WHOSE ENTRY IS IT, in a list that a harness adds up over its files (Claude's `permissions.deny`) and that stands in a runtime's home.
 * The profile's settings files fill it, and so does the person from inside the harness. The home's record names what Ferretry wrote, so
 * an entry leaves the home with the file that named it, and a guard the person set there themselves stays.
 */
import { listAt, type SettingsObject } from '../settings.ts';

/** How a record names such a list, and behind a colon each entry Ferretry wrote into it. */
export const LIST_LINE = 'list:';

type Paths = readonly (readonly string[])[];
type Members = Readonly<Record<string, string>>;
type Hash = (value: unknown) => string;

const nameOf = (path: readonly string[]): string => `${LIST_LINE}${path.join('.')}`;

/**
 * What the record keeps of a plan's lists: hashes, never a word of them. The line of the list names all of it. An entry has a line of its
 * own only where Ferretry put it there: one that stood before, and that a record of this list does not call ours, is the person's, and
 * stays when the profile names it for a while and then no more.
 */
export function listMembers(
  planned: SettingsObject,
  paths: Paths,
  hash: Hash,
  { standing, members }: { readonly standing: SettingsObject; readonly members: Members },
): Record<string, string> {
  return Object.fromEntries(
    paths.flatMap(path => {
      const name = nameOf(path);
      const list = (listAt(planned, path) ?? []).map(hash);
      const stood = new Set(members[name] === undefined ? [] : (listAt(standing, path) ?? []).map(hash));
      const ours = list.filter(entry => !stood.has(entry) || members[`${name}:${entry}`] !== undefined);
      return [[name, hash(listAt(planned, path) ?? [])], ...ours.map(entry => [`${name}:${entry}`, entry])];
    }),
  );
}

/** Whether the record knows these very lists. One from before they were kept does not. */
export const listsRecorded = (members: Members, planned: SettingsObject, paths: Paths, hash: Hash): boolean =>
  paths.every(path => members[nameOf(path)] === hash(listAt(planned, path) ?? []));

/** `document` with `list` at the path, or without that key when there is none, and without a parent that held nothing else. */
function withList(
  document: SettingsObject,
  path: readonly string[],
  list: readonly unknown[] | undefined,
): SettingsObject {
  const [key, ...rest] = path as [string, ...string[]];
  const { [key]: current, ...others } = document;
  if (rest.length === 0) return list === undefined ? others : { ...document, [key]: list };
  const inner = withList((current ?? {}) as SettingsObject, rest, list);
  return Object.keys(inner).length === 0 ? others : { ...document, [key]: inner };
}

/**
 * `merged` (the plan over what stands) with each such list as it belongs: the plan's entries, then those nobody but the person can have
 * put there. Where the same entries stand already, they stand as they are. Without a record of the list nobody can tell them apart, and
 * the plan's list takes the place of the other, as it always did.
 */
export function withOwnEntries(
  merged: SettingsObject,
  {
    standing,
    planned,
    members,
  }: { readonly standing: SettingsObject; readonly planned: SettingsObject; readonly members: Members },
  paths: Paths,
  hash: Hash,
): SettingsObject {
  return paths.reduce<SettingsObject>((document, path) => {
    const name = nameOf(path);
    const stood = listAt(standing, path);
    if (stood === undefined || members[name] === undefined) return document;
    const ours = listAt(planned, path);
    const named = new Set((ours ?? []).map(hash));
    const own = stood.filter(entry => !named.has(hash(entry)) && members[`${name}:${hash(entry)}`] === undefined);
    const next = [...(ours ?? []), ...own];
    const before = new Set(stood.map(hash));
    const same = next.length === stood.length && next.every(entry => before.has(hash(entry)));
    return withList(document, path, same ? stood : next.length === 0 && ours === undefined ? undefined : next);
  }, merged);
}
