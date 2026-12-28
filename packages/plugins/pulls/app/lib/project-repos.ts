/**
 * WHICH REPOSITORIES A LINK MAY LEAD TO: those of the project it stands in, as the DAEMON answers it (for a ferret, the project its folder
 * is in, with every repository of it). Read once for a place while a link to GitHub is drawn there, and again when it is asked for after
 * {@link FRESH_MS} or a project changed. Asking costs GitHub nothing: the daemon answers from what it holds.
 */
import { ProjectChanged } from '@ferretry/plugin-projects/contract';
import type { LinkPlace } from '@ferretry/app';
import { z } from 'zod';
import type { FerretRepoStatus, RepoRef } from '../../contract/index.ts';
import { type PullsClient, pullsApi } from './client.ts';

/** One answer serves every link of the same place this long. */
export const FRESH_MS = 5 * 60_000;
/** A read that failed is tried again this long after it, at the next link drawn. */
export const RETRY_MS = 30_000;

type Repo = Pick<RepoRef, 'owner' | 'name'>;
export interface PlaceRepos {
  readonly project: string;
  /** Every GitHub repository of the project that a connected account can read, by `owner/name` in small letters, as the project spells it. */
  readonly repos: ReadonlyMap<string, Repo>;
}

export const repoKey = (repo: Repo): string => `${repo.owner}/${repo.name}`.toLowerCase();
const placeKey = (place: LinkPlace): string => ('ferret' in place ? `f:${place.ferret}` : `p:${place.project}`);

const REMOTE = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/iu;
const ProjectsSchema = z.array(
  z.looseObject({
    id: z.string(),
    accounts: z.array(z.string()).optional(),
    repos: z.array(z.looseObject({ remote: z.string().optional(), account: z.string().optional() })).optional(),
  }),
);

/** A project's own record: a repository counts when it, or the project, is linked to an account (the daemon's own rule for reading one). */
async function ofProject(client: PullsClient, id: string): Promise<PlaceRepos | undefined> {
  const list = ProjectsSchema.parse(await client.call('GET /v1/projects', { quiet: true }));
  const project = list.find(each => each.id === id);
  if (project === undefined) return undefined;
  const repos = new Map<string, Repo>();
  for (const each of project.repos ?? []) {
    const [, owner, name] = REMOTE.exec(each.remote ?? '') ?? [];
    if (owner === undefined || name === undefined) continue;
    if (each.account === undefined && project.accounts?.[0] === undefined) continue;
    repos.set(repoKey({ owner, name }), { owner, name });
  }
  return { project: id, repos };
}

/**
 * Whether our pages can read this repository. The answer for a ferret names every repository of its project, also one attached from outside
 * the project's folder (its folder is then a whole path); the daemon's page reads take only those inside, so a link to such a one stays GitHub's.
 */
const readable = (row: FerretRepoStatus): boolean => row.needsAccount !== true && row.folder?.startsWith('/') !== true;

async function ofFerret(client: PullsClient, ferret: string): Promise<PlaceRepos | undefined> {
  const answer = await pullsApi(client).projectForFerret({ params: { ferret }, quiet: true });
  if (answer.outcome !== 'project') return undefined;
  return {
    project: answer.project,
    repos: new Map(answer.repos.filter(readable).map(row => [repoKey(row.repo), row.repo])),
  };
}

interface Entry {
  answer?: PlaceRepos | undefined;
  /** When it is read again at the next asking; absent: at once. */
  freshUntil?: number;
  reading: boolean;
  /** A project changed while it was being read: that answer may be the old one. */
  again?: boolean;
  /** Moves with every new answer, so what was made of the last one is made again. */
  version: number;
  readonly listeners: Set<() => void>;
}

export class ProjectRepos {
  readonly #places = new Map<string, Entry>();
  #stop: (() => void) | undefined;

  constructor(
    private readonly client: PullsClient,
    private readonly now: () => number = () => Date.now(),
  ) {}

  #entry(place: LinkPlace): Entry {
    const key = placeKey(place);
    let entry = this.#places.get(key);
    if (entry === undefined) {
      entry = { reading: false, version: 0, listeners: new Set() };
      this.#places.set(key, entry);
    }
    return entry;
  }

  /** What is known of a place now, and which answer that is. */
  known(place: LinkPlace): { readonly answer: PlaceRepos | undefined; readonly version: number } {
    const entry = this.#places.get(placeKey(place));
    return { answer: entry?.answer, version: entry?.version ?? 0 };
  }

  /** Keeps a place known while somebody listens. */
  watch(place: LinkPlace, listener: () => void): () => void {
    const entry = this.#entry(place);
    entry.listeners.add(listener);
    this.#stop ??= this.client.subscribe?.(ProjectChanged, () => {
      for (const [key, each] of this.#places) {
        delete each.freshUntil;
        if (each.reading) each.again = true;
        else if (each.listeners.size > 0)
          this.#read(key.startsWith('f:') ? { ferret: key.slice(2) } : { project: key.slice(2) });
      }
    });
    this.#read(place);
    return () => {
      entry.listeners.delete(listener);
      if ([...this.#places.values()].some(each => each.listeners.size > 0)) return;
      this.#stop?.();
      this.#stop = undefined;
    };
  }

  #read(place: LinkPlace): void {
    const entry = this.#entry(place);
    if (entry.reading || (entry.freshUntil !== undefined && this.now() < entry.freshUntil)) return;
    entry.reading = true;
    const settle = (answer: PlaceRepos | undefined, fresh = FRESH_MS): void => {
      entry.reading = false;
      entry.freshUntil = this.now() + fresh;
      entry.answer = answer;
      entry.version += 1;
      for (const listener of [...entry.listeners]) listener();
      if (entry.again !== true) return;
      delete entry.again;
      delete entry.freshUntil;
      this.#read(place);
    };
    void ('ferret' in place ? ofFerret(this.client, place.ferret) : ofProject(this.client, place.project)).then(
      answer => settle(answer),
      // Not read (offline, refused): a good answer stands, and with none a link stays GitHub's. The next link drawn after a while asks again.
      () => settle(entry.answer, RETRY_MS),
    );
  }
}

const STORES = new WeakMap<object, ProjectRepos>();

/** The one store of a daemon's client. */
export function projectReposOf(client: PullsClient): ProjectRepos {
  let store = STORES.get(client);
  if (store === undefined) {
    store = new ProjectRepos(client);
    STORES.set(client, store);
  }
  return store;
}
