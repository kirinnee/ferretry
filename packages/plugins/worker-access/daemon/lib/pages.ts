import type { BrowserPlace, BrowsersPlaces } from '@ferretry/plugin-browsers/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { RemoteEnd, RemotePagesApi } from '@ferretry/plugin-remotes/contract';
import { calledOf, type PageAnswer, type PageRequest, type RunEnd } from '../../contract/index.ts';
import type { CommandLog } from './log.ts';
import type { WorkerAccess } from './service.ts';

export interface PagePorts {
  readonly pages: RemotePagesApi;
  /** Browsers' one door for a page on another computer; `undefined` while Browsers is off. */
  readonly places: () => BrowsersPlaces | undefined;
  readonly ferretName: (ferret: FerretId) => Promise<string>;
  readonly nowMs: () => number;
  readonly once: () => string;
  readonly warn: (line: string) => void;
}

const refused = (sentence: string) => ({ kind: 'refused', sentence: sentence.slice(0, 600) }) as const;
/** One browser for each yes: who it was given to, and where. */
const keyOf = (grant: { readonly worker: string; readonly ferret: string }): string =>
  `${grant.worker}/${grant.ferret}`;

/** The address as it will be opened: web pages and nothing else. */
const webAddress = (text: string): URL | undefined => {
  const url = URL.parse(text);
  return url !== null && /^https?:$/u.test(url.protocol) && url.hostname !== '' ? url : undefined;
};

/**
 * Web pages on worker computers, from this side. The browser of a yes belongs to the worker; a page in it is the ferret's own page here, for the same
 * tools as every other. Each opening is written down before anything is sent, by its host alone: an address can carry a key.
 */
export class WorkerPages {
  /** What was written down and is not over, by the browser it stands in. */
  readonly #open = new Map<string, { readonly worker: string; readonly runs: Set<string> }>();

  constructor(
    private readonly ports: PagePorts,
    private readonly access: Pick<WorkerAccess, 'under' | 'still' | 'onEnd' | 'secretsIn' | 'counted'>,
    private readonly log: Pick<CommandLog, 'addPage'>,
  ) {
    access.onEnd((grant, because) => {
      const key = keyOf(grant);
      this.#over(key, { kind: 'ended', code: null, dropped: 0, because });
      void this.ports
        .places()
        ?.end(key, because)
        .catch((error: unknown) => this.ports.warn(`a browser on a worker could not be closed: ${String(error)}`));
    });
  }

  async open(ferret: FerretId, { worker: reference, url: text, name }: PageRequest): Promise<PageAnswer> {
    const under = this.access.under(ferret, reference, 'page');
    if ('sentence' in under) return under;
    const { worker, grant } = under;
    const places = this.ports.places();
    if (places === undefined) return refused('Browsers are off on this machine, so no page can be opened.');
    const url = webAddress(text);
    if (url === undefined) return refused('Only a web address opens there: it begins with http:// or https://.');
    const key = keyOf(grant);
    const run = this.ports.once();
    const standing = this.#open.get(key) ?? { worker: worker.id, runs: new Set<string>() };
    try {
      await this.log.addPage(worker.id, {
        format: 1,
        line: 'page',
        run,
        at: this.ports.nowMs(),
        ferret,
        ferretName: await this.ports.ferretName(ferret),
        grant: grant.ferret,
        page: url.host,
      });
    } catch (error) {
      this.ports.warn(`a page on a worker could not be written down: ${String(error)}`);
      return refused('This page could not be written down, so it was not opened.');
    }
    standing.runs.add(run);
    this.#open.set(key, standing);
    const place: BrowserPlace = {
      key,
      name: calledOf(worker),
      secretsIn: async words => await this.access.secretsIn(words),
      start: async ({ view, prefix }) => {
        const opened = await this.ports.pages.open(
          worker.id,
          { id: this.ports.once(), ferret: grant.ferret, view, prefix },
          // The last look, with nothing between it and the sending.
          () => this.access.still(ferret, worker.id, 'page'),
        );
        if (!opened.ok) return opened;
        const { process: browser } = opened;
        void browser.ended.then(end => this.#over(key, endOf(end)));
        return opened;
      },
    };
    const opened = await places.open(ferret, place, { name, url: url.href });
    if (!opened.ok) {
      standing.runs.delete(run);
      this.#write(worker.id, run, refused(opened.sentence));
      return refused(opened.sentence);
    }
    this.access.counted(grant, 'page');
    return { kind: 'opened', name, worker: calledOf(worker) };
  }

  /** The browser of a yes is over, and every page in it. */
  #over(key: string, end: RunEnd): void {
    const standing = this.#open.get(key);
    this.#open.delete(key);
    for (const run of standing?.runs ?? []) this.#write(standing?.worker ?? '', run, end);
  }

  #write(worker: string, run: string, end: RunEnd): void {
    void this.log
      .addPage(worker, { format: 1, line: 'over', run, at: this.ports.nowMs(), end })
      .catch((error: unknown) => this.ports.warn(`the end of a page could not be written down: ${String(error)}`));
  }
}

const endOf = ({ code, sentence, linkLost }: RemoteEnd): RunEnd =>
  linkLost === true
    ? { kind: 'lost', started: true, sentence }
    : { kind: 'ended', code, dropped: 0, because: sentence.slice(0, 600) };
