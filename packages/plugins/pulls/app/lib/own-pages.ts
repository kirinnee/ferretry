/**
 * WHERE A github.com LINK LEADS (`app.own-pages`, read by the app's `TextLink`): to our own page, when `githubLink` knows what the address
 * is AND its repository is one of the project the link stands in AND an account of ours can read it. Everything else is `undefined`, so the
 * link stays GitHub's. The words around a link decide none of this: a stranger can write an address, not the project it is read in.
 */
import type { LinkPlace, OwnPage, OwnPages } from '@ferretry/app';
import type { PullsClient } from './client.ts';
import { type GithubLink, githubLink } from './github-link.ts';
import { linkNamesOf } from './link-names.ts';
import { pageOfThing } from './open-thing.ts';
import { projectReposOf, repoKey } from './project-repos.ts';
import type { Thing } from './thing.ts';

/** The thing a link names, in the project it was found in and as that project spells the repository. */
export function thingOfLink(
  link: GithubLink,
  project: string,
  repo: { readonly owner: string; readonly name: string },
): Thing {
  const { owner, name } = repo;
  if (link.kind === 'run')
    return {
      kind: 'run',
      project,
      owner,
      name,
      runId: link.runId,
      ...(link.attempt === undefined ? {} : { attempt: link.attempt }),
      ...(link.jobId === undefined ? {} : { jobId: link.jobId }),
    };
  const at = link.comment === undefined ? {} : { at: { comment: link.comment } };
  if (link.kind === 'issue') return { kind: 'issue', project, owner, name, number: link.number, ...at };
  return {
    kind: 'pull',
    project,
    owner,
    name,
    number: link.number,
    ...(link.tab === undefined ? {} : { tab: link.tab }),
    ...at,
  };
}

export function ownPagesFor({ client, daemon }: { readonly client: PullsClient; readonly daemon: string }): OwnPages {
  const places = projectReposOf(client);
  const names = linkNamesOf(client);
  const make = (href: string, place: LinkPlace): OwnPage | undefined => {
    const link = githubLink(href);
    const { answer } = places.known(place);
    const repo = link === undefined ? undefined : answer?.repos.get(repoKey(link));
    return link === undefined || answer === undefined || repo === undefined
      ? undefined
      : pageOfThing(daemon, thingOfLink(link, answer.project, repo), names);
  };
  return {
    claims: href => githubLink(href) !== undefined,
    version: place => `${String(places.known(place).version)}.${String(names.version)}`,
    find: make,
    watch: (place, listener) => {
      let project: string | undefined;
      let stopNames: (() => void) | undefined;
      // The names of the project the place turned out to be in.
      const name = (): void => {
        const found = places.known(place).answer?.project;
        if (found === project) return;
        stopNames?.();
        project = found;
        stopNames = found === undefined ? undefined : names.watch(found, listener);
      };
      const stop = places.watch(place, () => {
        name();
        listener();
      });
      name();
      return () => {
        stop();
        stopNames?.();
      };
    },
  };
}
