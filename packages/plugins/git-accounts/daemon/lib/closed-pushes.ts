/**
 * A push to a linked repository, closed for a ferret that works in no repository of its own project (ownership table lines 8a and 8b): Git is
 * told that the address, for a PUSH only, is a path that cannot exist. The push fails at once, before any program or network is asked, and
 * the path in Git's own error says what to do. Fetching, and every repository no project links, stay the person's own.
 *
 * Git compares the START of the address as it is written (`url.<base>.pushInsteadOf`, the longest match wins). So every spelling is its own
 * line, and an address without `.git` would close `acme/app-two` with `acme/app`: each longer name is given back to what the person's own
 * settings make of it ({@link pushAddress}).
 *
 * What it does not catch, declared: a remote with a `pushurl` of its own; a name or token in the address (`https://name@github.com/…`:
 * Ferretry never writes such text down); other capital letters, or an extra slash; the RARE spellings without `.git`; an `insteadOf` in the
 * repository's own settings, or in ones the person includes for some folders only (`includeIf`). What it closes too much: a repository called
 * `app.git…` beside a linked `app` (but `.github…`, `.gitlab…` and `.gitops…`), and longer names the person reaches with a token in the address. It stops a mistake, not a program of the same user that means to get round it.
 */
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { remoteRepository } from '../../contract/repository.ts';

/** One `url.<base>.insteadOf` (or `pushInsteadOf`) of the person's own Git settings. */
export interface PushRule {
  readonly base: string;
  readonly prefix: string;
  readonly push: boolean;
}

/** What of the person's own Git settings the closed pushes must respect. */
export interface PersonGit {
  readonly rules: readonly PushRule[];
  /** Their `protocol.<name>.allow`, by name (`''` for the one that counts for all). */
  readonly transports: ReadonlyMap<string, string>;
}

/**
 * The transports a ferret's Git may use ONLY while it can read the settings file. Git says nothing about an included file that is gone, so the
 * start says "never" beside the include, and the file, read last, says what the person has. No file: Git refuses to push and to fetch.
 */
export const GUARDED_TRANSPORTS = ['ssh', 'https', 'http'] as const;

export interface LinkedRepository {
  /** `owner/name` as the project's record writes it. */
  readonly name: string;
  /** The ssh nicknames its remote is written with (`github-work`, or with the port the address names). */
  readonly nicknames: readonly { readonly name: string; readonly port?: number | undefined }[];
}

/** The settings file's name in this plugin's private folder for ferrets (`adapters/run-folder.ts` takes no other). */
export const CLOSED_PUSHES_FILE = 'closed-pushes.gitconfig';
const CLOSED = '/dev/null/start-this-ferret-in-the-own-folder-of';
/** Git compares every line with every other as it reads them: this many cost a push about two seconds, and any other command a tenth. */
const MOST_LINES = 45_000;
/** What can follow a repository's name in a longer one. `.git` is the address's own end; behind it only the everyday names are given back. */
const LONGER = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.',
  '.github',
  '.gitlab',
  '.gitops',
];
/** An address with somebody's name or token in it (`https://name:token@…`): such text is never written down. */
const HOLDS_A_SECRET = /^(?:https?:\/\/[^/]*@|[a-z+]+:\/\/[^/@]*:[^/@]*@)/iu;

/** Every repository of a project that has a Git account (its first one, or a repository's own), on `host`. */
export function linkedRepositories(projects: readonly ProjectInfo[], host: string): readonly LinkedRepository[] {
  const found = new Map<string, { name: string; nicknames: Map<string, LinkedRepository['nicknames'][number]> }>();
  for (const project of projects) {
    const repos = [...(project.repos ?? []), ...(project.extraRepos ?? [])];
    if (project.accounts?.[0] === undefined && !(project.repos ?? []).some(repo => repo.account !== undefined))
      continue;
    for (const repo of repos) {
      const id = remoteRepository(repo.remote, host);
      if (id === undefined) continue;
      const name = repo.remote?.split('/').slice(-2).join('/') ?? id;
      const entry = found.get(name) ?? { name, nicknames: new Map() };
      if (repo.via !== undefined)
        entry.nicknames.set(`${repo.via}:${String(repo.viaPort ?? '')}`, { name: repo.via, port: repo.viaPort });
      found.set(name, entry);
    }
  }
  return [...found.values()].map(({ name, nicknames }) => ({ name, nicknames: [...nicknames.values()] }));
}

/** What Git would push to for this address with only the person's own rules: the longest `pushInsteadOf`, else the longest `insteadOf`. */
export function pushAddress(address: string, rules: readonly PushRule[]): string {
  for (const push of [true, false]) {
    let best: PushRule | undefined;
    for (const rule of rules)
      if (rule.push === push && address.startsWith(rule.prefix) && rule.prefix.length > (best?.prefix.length ?? 0))
        best = rule;
    if (best !== undefined) return best.base + address.slice(best.prefix.length);
  }
  return address;
}

const quoted = (text: string): string => `"${text.replace(/[\\"]/gu, '\\$&')}"`;
const line = (base: string, prefix: string): string => `[url ${quoted(base)}]\n\tpushInsteadOf = ${quoted(prefix)}\n`;

export const openTransports = ({ transports }: PersonGit): string =>
  GUARDED_TRANSPORTS.map(
    name => `[protocol "${name}"]\n\tallow = ${quoted(transports.get(name) ?? transports.get('') ?? 'always')}\n`,
  ).join('');

/** The Git settings that close a push to each of them; `undefined` when they are too many for Git to read on every command. */
export function closedPushes(
  repositories: readonly LinkedRepository[],
  rules: readonly PushRule[],
  host: string,
): string | undefined {
  const lines = new Map<string, string>();
  for (const { name, nicknames } of repositories) {
    const everyday = [
      `git@${host}:${name}`,
      `https://${host}/${name}`,
      `ssh://git@${host}/${name}`,
      ...nicknames.flatMap(nickname => [`${nickname.name}:${name}`, `git@${nickname.name}:${name}`]),
    ];
    // The person's own short forms (`gh:acme/app`): Git compares what is written, before it makes the long address of it.
    const short = everyday.flatMap(address =>
      rules
        .filter(rule => address.startsWith(rule.base) && !HOLDS_A_SECRET.test(rule.prefix))
        .map(rule => rule.prefix + address.slice(rule.base.length)),
    );
    const rare = [
      `${host}:${name}`,
      `ssh://${host}/${name}`,
      `ssh://git@ssh.${host}:443/${name}`,
      `http://${host}/${name}`,
      ...nicknames.flatMap(nickname => {
        const at = nickname.port === undefined ? nickname.name : `${nickname.name}:${String(nickname.port)}`;
        return [`ssh://${at}/${name}`, `ssh://git@${at}/${name}`];
      }),
    ];
    for (const address of new Set([...everyday, ...short])) {
      for (const more of LONGER) {
        const given = pushAddress(address + more, rules);
        // A longer name this person reaches with a secret in the address stays closed with the shorter one.
        if (!lines.has(address + more) && !HOLDS_A_SECRET.test(given)) lines.set(address + more, given);
      }
      lines.set(address, `${CLOSED}/${name}`);
      lines.set(`${address}.git`, `${CLOSED}/${name}.git`);
    }
    for (const address of rare) lines.set(`${address}.git`, `${CLOSED}/${name}.git`);
    if (lines.size > MOST_LINES) return undefined;
  }
  return [...lines].map(([prefix, base]) => line(base, prefix)).join('');
}
