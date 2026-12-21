/**
 * HOW THE OWNER KEEPS THIS ACCOUNT (W3-1 part 2): a favourite star, tags, and archive. None of it is secret. Archive hides
 * the account from ferrets entirely (they read it as Never) and from the default list; unarchive brings it back to
 * Ask first, and getting Use automatically again is the passkey act it always was.
 */
import { ActionButton } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import type { AccountSummary } from '../../../contract/routes/index.ts';
import { ARCHIVE_WORDS, withTag } from '../../lib/account-organise.ts';
import { Archive, Plus, Star, X } from '../../shell.tsx';
import { type AccountOps, INPUT } from './accounts-parts.tsx';

export function AccountKeepPanel({
  account,
  ops,
  busy,
}: {
  readonly account: AccountSummary;
  readonly ops: AccountOps;
  readonly busy: boolean;
}): ReactNode {
  const [typed, setTyped] = useState('');
  const tags = account.tags ?? [];
  const favourite = account.favourite === true;
  const archived = account.archived === true;
  const addTag = async (): Promise<void> => {
    const next = withTag(tags, typed);
    if (next.length === tags.length) return setTyped('');
    if (await ops.putAccount(account.id, { tags: [...next] })) setTyped('');
  };
  return (
    <section aria-label="Keep this account" className="flex min-w-0 flex-col gap-3" data-accounts-keep="">
      <h4 className="m-0 text-cell font-medium text-fg">Keep it organised</h4>
      <div>
        <button
          aria-pressed={favourite}
          className="kt-btn min-h-[44px]"
          data-accounts-favourite=""
          disabled={busy}
          onClick={() => void ops.putAccount(account.id, { favourite: !favourite })}
          type="button"
        >
          <Star aria-hidden="true" className={favourite ? 'text-warn' : 'text-faint'} size={14} />{' '}
          {favourite ? 'Favourite' : 'Make a favourite'}
        </button>
      </div>
      <div className="flex min-w-0 flex-col gap-2" data-accounts-tags="">
        <span className="text-cell font-medium text-fg">Tags</span>
        <ul aria-label="Tags" className="m-0 flex min-w-0 list-none flex-wrap gap-1 p-0">
          {tags.length === 0 ? <li className="text-meta text-muted">No tags yet.</li> : null}
          {tags.map(tag => (
            <li className="kt-badge inline-flex items-center gap-1" data-accounts-tag={tag} key={tag}>
              {tag}
              <button
                aria-label={`Remove tag ${tag}`}
                className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center border-0 bg-transparent text-muted"
                disabled={busy}
                onClick={() => void ops.putAccount(account.id, { tags: tags.filter(each => each !== tag) })}
                type="button"
              >
                <X aria-hidden="true" size={12} />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex min-w-0 flex-wrap gap-2">
          <input
            aria-label="New tag"
            autoComplete="off"
            className={`${INPUT} max-w-[16rem]`}
            data-accounts-tag-input=""
            disabled={busy}
            maxLength={24}
            onChange={event => setTyped(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              void addTag();
            }}
            placeholder="work"
            value={typed}
          />
          <button
            className="kt-btn min-h-[44px]"
            data-accounts-tag-add=""
            disabled={busy || typed.trim() === ''}
            onClick={() => void addTag()}
            type="button"
          >
            <Plus aria-hidden="true" size={14} /> Add tag
          </button>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2" data-accounts-archive="">
        <p className="m-0 text-meta text-muted">{ARCHIVE_WORDS}</p>
        <div>
          <ActionButton
            busyLabel={archived ? 'Unarchiving…' : 'Archiving…'}
            className="min-h-[44px]"
            data-accounts-archive-toggle=""
            disabled={busy}
            icon={<Archive aria-hidden="true" size={14} />}
            onAction={() => (archived ? ops.unarchive(account.id) : ops.archive(account.id))}
          >
            {archived ? 'Unarchive' : 'Archive'}
          </ActionButton>
        </div>
      </div>
    </section>
  );
}
