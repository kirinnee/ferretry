/**
 * What a project's open pull requests and newest CI runs are called, for the words of a link to one: `GET /v1/pulls/names/:project`. Out of
 * what the watch holds already, so it asks GitHub nothing, and small beside the watch’s own answer: a title and a word each.
 */
import { z } from 'zod';
import { CI_STATES, RepoRefSchema } from './wire.ts';
import type { WatchProjectView } from './watch.ts';

export const LINK_NAMES_ROUTE = 'GET /v1/pulls/names/:project';
/** The most of each kind one answer names; past it the oldest are left out, and a link to one keeps its own words. */
export const MAX_LINK_NAMES = 2_000;

const Repo = RepoRefSchema.pick({ owner: true, name: true });
export const LinkNamesSchema = z.strictObject({
  pulls: z
    .array(
      z.strictObject({
        repo: Repo,
        number: z.number().int().positive(),
        title: z.string().max(200),
        ci: z.enum(CI_STATES),
      }),
    )
    .max(MAX_LINK_NAMES),
  runs: z
    .array(
      z.strictObject({
        repo: Repo,
        id: z.number().int().nonnegative(),
        name: z.string().max(200),
        ci: z.enum(CI_STATES),
      }),
    )
    .max(MAX_LINK_NAMES),
});
export type LinkNames = z.infer<typeof LinkNamesSchema>;

/** The names out of one project's watch; none for a project that is not watched. */
export function linkNames(view: WatchProjectView | undefined): LinkNames {
  const repos = view?.repos ?? [];
  const cut = (text: string): string => [...text].slice(0, 100).join('');
  return {
    pulls: repos
      .flatMap(({ repo, pulls }) =>
        pulls.map(({ number, title, ci }) => ({
          repo: { owner: repo.owner, name: repo.name },
          number,
          title: cut(title),
          ci,
        })),
      )
      .slice(0, MAX_LINK_NAMES),
    runs: repos
      .flatMap(({ repo, runs = [] }) =>
        runs.map(({ id, name, ci }) => ({ repo: { owner: repo.owner, name: repo.name }, id, name: cut(name), ci })),
      )
      .slice(0, MAX_LINK_NAMES),
  };
}
