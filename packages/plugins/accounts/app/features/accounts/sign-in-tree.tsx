/**
 * THE SIGN-IN TREE OF ONE PROFILE (W1-7), read-only: "GitHub signs in with Google" drawn as what it is. Google is the root,
 * GitHub hangs under it, another site under GitHub. Every line is `site · account · profile`, with where it stands
 * (signed in, needs sign-in, expired) and, as information only, the other profiles that hold a sign-in this one does not.
 *
 * The daemon built the tree (`GET /v1/accounts/sign-in-trees`); this only orders and words it. Names, places and times:
 * nothing on it can show a credential, a username or what a browser profile holds. Nothing here acts: the change of a
 * link, the grant and the sign-in itself are later pieces.
 */
import { Badge, relativeTime } from '@ferretry/app';
import type { ReactNode } from 'react';
import type { SignInTree } from '../../../contract/routes/index.ts';
import { placeTitle } from '../../lib/accounts-screen.ts';
import { STATUS_WORDS, type TreeStatus, statusOf, treeLines } from '../../lib/sign-in-tree.ts';

const TONES: Readonly<Record<TreeStatus, 'ok' | 'warn' | 'pend'>> = {
  'signed-in': 'ok',
  'needs-sign-in': 'pend',
  expired: 'warn',
};

/** Each level steps in this far; deeper than the cap stays put, so a 9-link chain still fits a phone. */
const INDENT_REM = 1;
const MAX_INDENT_LEVELS = 5;

export function SignInTreeView({ tree }: { readonly tree: SignInTree }): ReactNode {
  return (
    <ul
      aria-label={`Sign-in tree of ${tree.profile}`}
      className="m-0 flex min-w-0 list-none flex-col gap-2 p-0"
      data-sign-in-tree={tree.profile}
    >
      {treeLines(tree).map(({ node, depth }) => {
        const status = statusOf(node);
        return (
          <li
            key={node.signIn}
            className={`flex min-w-0 flex-col gap-1 ${depth === 0 ? '' : 'border-l border-border pl-2'}`}
            data-sign-in-node={node.signIn}
            data-sign-in-depth={depth}
            data-sign-in-status={status}
            style={{ marginInlineStart: `${Math.min(depth, MAX_INDENT_LEVELS) * INDENT_REM}rem` }}
          >
            <span className="sr-only">Level {depth + 1}</span>
            <p className="m-0 min-w-0 break-words text-cell text-fg" data-sign-in-line="">
              {placeTitle(node.place)} · {node.account.label} · <code className="mono">{tree.profile}</code>
            </p>
            <p className="m-0 flex min-w-0 flex-wrap items-center gap-1 text-meta text-muted">
              <Badge tone={TONES[status]} data-sign-in-badge="">
                {STATUS_WORDS[status]}
              </Badge>
              {node.seenAt === undefined ? null : <span>seen {relativeTime(node.seenAt)}</span>}
              {node.elsewhere === undefined ? null : (
                <Badge
                  tone="accent"
                  data-sign-in-elsewhere=""
                  title="Information only: a different login in another profile. It does not change this one."
                >
                  elsewhere: {node.elsewhere.join(', ')}
                </Badge>
              )}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
