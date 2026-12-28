/**
 * WHAT A LINK'S THING IS CALLED: the titles of a project's open pull requests and the names of its newest CI runs, with how their CI stands,
 * out of what the DAEMON holds (`contract/link-names.ts`; GitHub is not asked). Read once for a project while a link of it is on screen, again
 * after {@link FRESH_MS}, and a little after the daemon says the project's pull requests moved. A daemon that does not know the question
 * answers nothing: links keep their own words.
 */
import { type LinkNames, PullsChanged } from '../../contract/index.ts';
import { type PullsClient, pullsApi } from './client.ts';
import { FRESH_MS, repoKey } from './project-repos.ts';
import type { Thing } from './thing.ts';

type CiWord = LinkNames['pulls'][number]['ci'];
export interface LinkName {
  readonly title: string;
  readonly ci: CiWord;
}
/** A project that keeps moving is read at most this often. */
export const SETTLE_MS = 15_000;

const nameKey = (kind: 'pull' | 'run', repo: Parameters<typeof repoKey>[0], id: number): string =>
  `${kind}:${repoKey(repo)}:${String(id)}`;

interface Entry {
  names: ReadonlyMap<string, LinkName>;
  freshUntil: number;
  reading: boolean;
  timer?: ReturnType<typeof setTimeout> | undefined;
  readonly listeners: Set<() => void>;
}

export class LinkNamesStore {
  readonly #projects = new Map<string, Entry>();
  #stop: (() => void) | undefined;
  #version = 0;

  constructor(
    private readonly client: PullsClient,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Moves with every new answer. */
  get version(): number {
    return this.#version;
  }

  /** What a thing is called now; nothing for an issue, a closed pull request or an old run. */
  readonly of = (thing: Thing): LinkName | undefined =>
    thing.kind === 'issue'
      ? undefined
      : this.#projects
          .get(thing.project)
          ?.names.get(nameKey(thing.kind, thing, thing.kind === 'pull' ? thing.number : thing.runId));

  readonly watch = (project: string, listener: () => void): (() => void) => {
    const entry = this.#entry(project);
    entry.listeners.add(listener);
    this.#stop ??= this.client.subscribe?.(PullsChanged, change => this.#moved(change.project));
    this.#read(project);
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) {
        clearTimeout(entry.timer);
        entry.timer = undefined;
      }
      if ([...this.#projects.values()].some(each => each.listeners.size > 0)) return;
      this.#stop?.();
      this.#stop = undefined;
    };
  };

  #entry(project: string): Entry {
    let entry = this.#projects.get(project);
    if (entry === undefined) {
      entry = { names: new Map(), freshUntil: 0, reading: false, listeners: new Set() };
      this.#projects.set(project, entry);
    }
    return entry;
  }

  #moved(project: string): void {
    const entry = this.#projects.get(project);
    if (entry === undefined) return;
    entry.freshUntil = 0;
    if (entry.listeners.size === 0 || entry.timer !== undefined) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      this.#read(project);
    }, SETTLE_MS);
  }

  #read(project: string): void {
    const entry = this.#entry(project);
    if (entry.reading || this.now() < entry.freshUntil) return;
    entry.reading = true;
    entry.freshUntil = this.now() + FRESH_MS;
    void pullsApi(this.client)
      .names({ params: { project }, quiet: true })
      .then(
        answer => {
          entry.names = new Map([
            ...answer.pulls.map(
              each => [nameKey('pull', each.repo, each.number), { title: each.title, ci: each.ci }] as const,
            ),
            ...answer.runs.map(
              each => [nameKey('run', each.repo, each.id), { title: each.name, ci: each.ci }] as const,
            ),
          ]);
          this.#version += 1;
          for (const listener of [...entry.listeners]) listener();
        },
        () => undefined,
      )
      .finally(() => {
        entry.reading = false;
      });
  }
}

const STORES = new WeakMap<object, LinkNamesStore>();

/** The one store of a daemon's client. */
export function linkNamesOf(client: PullsClient): LinkNamesStore {
  let store = STORES.get(client);
  if (store === undefined) {
    store = new LinkNamesStore(client);
    STORES.set(client, store);
  }
  return store;
}
