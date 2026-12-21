/**
 * The will-install list (RG-15): what an address offers, shown before a person adds it, with the honest line that
 * it says what lands on the machine and nothing about what that does. Everything drawn is the site's own text.
 */
import {
  SITE_OFFERS_NOTE,
  SITE_OFFERS_SHOWN,
  WILL_INSTALL_LINE,
  type SiteOffers,
} from '../../../contract/wire/registry-site.ts';
import { MarkedText } from '../registries/registry-review-view.tsx';
import { offersHeading, offersNotShown } from './sites-model.ts';

export function WillInstallList({ offers }: { readonly offers: SiteOffers }) {
  const hidden = offersNotShown(offers);
  return (
    <section className="flex min-w-0 flex-col gap-xs" aria-label="What it offers" data-will-install="">
      <h4 className="m-0 break-words text-cell font-semibold text-fg">
        {offers.name} · {offersHeading(offers)}
      </h4>
      <p className="m-0 text-meta text-muted" data-will-install-note="">
        {SITE_OFFERS_NOTE}
      </p>
      {offers.offers.length === 0 ? null : (
        <ul className="kt-groupcard m-0 list-none p-0" aria-label="Offered items">
          {offers.offers.map(offer => (
            <li key={offer.name} className="kt-grouprow min-w-0" data-will-install-item={offer.name}>
              <span className="min-w-0 flex-1 break-all text-cell text-fg">
                <MarkedText text={offer.name} />
              </span>
              <span className="text-meta text-muted">
                MCP server{offer.version === undefined ? '' : ` · ${offer.version}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 ? (
        <p className="m-0 text-meta text-muted" data-will-install-more="">
          And {hidden} more. The first {SITE_OFFERS_SHOWN} are shown.
        </p>
      ) : null}
      <p className="m-0 text-cell font-semibold text-warn" data-will-install-line="">
        {WILL_INSTALL_LINE}
      </p>
    </section>
  );
}
