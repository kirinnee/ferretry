import { ExternalLink } from '@ferretry/app/ui';
import { unreadWords, type RepoName, type WatchedUnread } from '../../../contract/index.ts';

/** One repository's reason for not reading, in plain words, with the one place to act when there is one. */
export function WhyUnread({ code, repo }: { readonly code: string; readonly repo: RepoName }) {
  const words = unreadWords(code, repo);
  return (
    <>
      {words.text}
      {words.link !== undefined && (
        <>
          {' '}
          <ExternalLink className="text-accent underline" href={words.link.href}>
            {words.link.label}
          </ExternalLink>
        </>
      )}
    </>
  );
}

/**
 * The repositories GitHub would not give a first read of, each by name with why: never a count alone, never "none". Said
 * where the list of that project's pull requests, CI or repositories would otherwise stand empty.
 */
export function RefusedRepos({
  refused,
  scope,
}: {
  readonly refused: readonly WatchedUnread[] | undefined;
  readonly scope: string;
}) {
  if (refused === undefined || refused.length === 0) return null;
  return (
    <ul className="m-0 grid list-none gap-xs p-0" data-refused-repos={scope}>
      {refused.map(entry => (
        <li
          className="min-w-0 rounded-panel border border-border-strong bg-surface-2 p-panel text-meta text-warn [overflow-wrap:anywhere]"
          data-refused-repo={`${entry.repo.owner}/${entry.repo.name}`}
          key={`${entry.repo.owner}/${entry.repo.name}`}
          role="status"
        >
          <b className="font-semibold text-fg">
            <bdi>
              {entry.repo.owner}/{entry.repo.name}
            </bdi>
          </b>{' '}
          could not be read. <WhyUnread code={entry.code} repo={entry.repo} />
        </li>
      ))}
    </ul>
  );
}
