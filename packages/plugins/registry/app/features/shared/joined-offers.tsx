/**
 * The will-install list of a registry you just joined (RG-15): its catalog is private until you are admitted, so this
 * is read right AFTER admission, from the publisher's own verified manifest, and says what each entry is by kind.
 * Everything drawn is the publisher's own text. It says what lands on this machine, not what it does there.
 */
import { useEffect, useState } from 'react';
import { Loading } from '@ferretry/app/ui';
import type { MemberSubscription } from '../../lib/member-keys.ts';
import { registryItemKindLabel } from '../../../contract/words.ts';
import { WILL_INSTALL_LINE } from '../../../contract/wire/registry-site.ts';
import { MarkedText } from '../registries/registry-review-view.tsx';
import { FailureLine } from '../registries/registry-parts.tsx';
import type { SharedBrowse, SharedController } from './shared-controller.ts';

/** Said on the join page itself, before admission: nothing about the catalog is visible yet. */
export const OFFERS_AFTER_JOIN = 'The list appears after you join';
export const OFFERS_LOADING = 'Reading what it offers…';
export const OFFERS_UNREADABLE = 'The list could not be read just now. Open it from Subscriptions.';
/** The most entries drawn per registry; the rest are counted. */
const SHOWN = 25;

export function OffersAfterJoin() {
  return (
    <section className="flex min-w-0 flex-col gap-xs" aria-label="What it offers" data-will-install-unavailable="">
      <h4 className="m-0 text-cell font-semibold text-fg">What it offers</h4>
      <p className="m-0 text-cell text-muted">{OFFERS_AFTER_JOIN}.</p>
      <p className="m-0 text-cell font-semibold text-warn" data-will-install-line="">
        {WILL_INSTALL_LINE}
      </p>
    </section>
  );
}

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly browse: SharedBrowse }
  | { readonly kind: 'failed' };

export function JoinedOffers({
  sub,
  members,
}: {
  readonly sub: MemberSubscription;
  /** Called as a method: the controller keeps private state, so it is never detached from its instance. */
  readonly members: Pick<SharedController, 'browse'>;
}) {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  useEffect(() => {
    let live = true;
    members.browse(sub).then(
      attempt => {
        if (live) setRead(attempt.kind === 'ok' ? { kind: 'ready', browse: attempt.value } : { kind: 'failed' });
      },
      () => {
        if (live) setRead({ kind: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [sub, members]);
  if (read.kind === 'reading') return <Loading kind="page" label={OFFERS_LOADING} />;
  if (read.kind === 'failed') return <FailureLine sentence={OFFERS_UNREADABLE} />;
  return (
    <div className="flex min-w-0 flex-col gap-sm" data-will-install="">
      {read.browse.registries.map(registry => {
        const entries = registry.manifest?.items ?? [];
        const hidden = Math.max(0, entries.length - SHOWN);
        return (
          <section
            key={registry.registryId}
            className="flex min-w-0 flex-col gap-xs"
            aria-label={`What ${registry.name} offers`}
          >
            <h4 className="m-0 break-words text-cell font-semibold text-fg">
              <MarkedText text={registry.name} /> ·{' '}
              {registry.manifest === undefined
                ? 'its list could not be verified.'
                : `It offers ${entries.length === 1 ? '1 item' : `${entries.length} items`}.`}
            </h4>
            {entries.length === 0 ? null : (
              <ul className="kt-groupcard m-0 list-none p-0" aria-label="Offered items">
                {entries.slice(0, SHOWN).map(entry => (
                  <li key={entry.itemId} className="kt-grouprow min-w-0" data-will-install-item={entry.name}>
                    <span className="min-w-0 flex-1 break-all text-cell text-fg">
                      <MarkedText text={entry.name} />
                    </span>
                    <span className="text-meta text-muted">{registryItemKindLabel(entry.kind)}</span>
                  </li>
                ))}
              </ul>
            )}
            {hidden > 0 ? (
              <p className="m-0 text-meta text-muted" data-will-install-more="">
                And {hidden} more. The first {SHOWN} are shown.
              </p>
            ) : null}
          </section>
        );
      })}
      <p className="m-0 text-cell font-semibold text-warn" data-will-install-line="">
        {WILL_INSTALL_LINE}
      </p>
    </div>
  );
}
