/**
 * WHAT PULLS PROVIDES TO A TEXT'S `%pull:owner/repo#7` (`conversation.reference-proof.pull`, docs/reference-standard.md §6). The repository is
 * proved the way a link to GitHub is (`own-pages.ts`): it is one of the project the text stands in, and an account of ours can read it. The
 * number is NOT looked up, so drawing a reference costs GitHub nothing; its page says when there is no such pull request.
 *
 * A press opens the pull request's tab beside the chat, at the file and lines the reference names; with no such chat, its whole page.
 */
import {
  type AppHookContext,
  type AppHookProviders,
  parseReferenceToken,
  type PullReference,
  type ReferenceProof,
  type ReferenceProofScope,
} from '@ferretry/app';
import type { PullsClient } from './lib/client.ts';
import { pageOfThing } from './lib/open-thing.ts';
import { projectReposOf, repoKey } from './lib/project-repos.ts';
import { notePressed, quotedUnder } from './lib/quoted-words.ts';
import type { PullThing } from './lib/thing.ts';

/** The place a reference names, as a page's address spells it. */
const placeIn = ({ path, line, endLine, old }: PullReference): Pick<PullThing, 'tab' | 'at'> =>
  path === undefined
    ? {}
    : {
        tab: 'files',
        at: {
          path,
          ...(line === undefined ? {} : { line }),
          ...(endLine === undefined ? {} : { endLine }),
          ...(old === true ? { side: 'left' as const } : {}),
        },
      };

/** One daemon's proof of the pull requests its texts name. `page` is how one is opened (a test hands its own). */
export const pullProof = (
  client: PullsClient,
  daemon: string,
  page: typeof pageOfThing = pageOfThing,
): ReferenceProof => {
  const places = projectReposOf(client);
  const listeners = new Set<() => void>();
  const thingOf = (key: string, { ferret }: ReferenceProofScope): PullThing | undefined => {
    const reference = parseReferenceToken(`%pull:${key}`);
    if (ferret === undefined || reference?.kind !== 'pull') return undefined;
    const { answer } = places.known({ ferret });
    const [owner = '', name = ''] = reference.repo.split('/');
    const repo = answer?.repos.get(repoKey({ owner, name }));
    if (answer === undefined || repo === undefined) return undefined;
    return {
      kind: 'pull',
      project: answer.project,
      owner: repo.owner,
      name: repo.name,
      number: reference.number,
      ...placeIn(reference),
    };
  };
  return {
    scope: 'ferret',
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: ({ ferret }) =>
      ferret === undefined
        ? () => undefined
        : places.watch({ ferret }, () => {
            for (const tell of [...listeners]) tell();
          }),
    prove: (key, scope) => (thingOf(key, scope) === undefined ? undefined : { key, state: 'open' }),
    here: (key, scope, opener) => {
      const thing = thingOf(key, scope);
      // Asked first at every press, also where the whole page opens: the words quoted under it go along to either.
      if (thing !== undefined) notePressed(thing, quotedUnder(opener));
      // Words in a page laid over the chat: the tab under it would open out of sight.
      return thing !== undefined && !opener?.closest('[data-overlay-screen]') && page(daemon, thing).here();
    },
    href: (key, scope) => {
      const thing = thingOf(key, scope);
      return thing === undefined ? undefined : page(daemon, thing).to;
    },
  };
};

/** The half's `shell.hooks` for the reference it proves, over this half's client on that daemon. */
export const referenceProofHooks: AppHookProviders = {
  'conversation.reference-proof.pull': ({ client, daemon }: AppHookContext) =>
    pullProof(client as unknown as PullsClient, daemon),
};
