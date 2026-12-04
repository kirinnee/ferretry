import type { OfflineMachineCopy } from './use-offline-copy.ts';
import { offlineCopyLine } from './pst-clock.ts';

/**
 * What the Inbox draws of a machine it cannot read live: the last open items this device saw there, under one line that
 * says when. READ ONLY — an answer given from a copy would be to an ask that may have changed, so the copy carries no
 * answer controls at all (the person answers once the live read lands, or from the ask itself when it opens).
 */
export function OfflineCopyList({ copies }: { readonly copies: readonly OfflineMachineCopy[] }) {
  if (copies.length === 0) return null;
  return (
    <div data-agenda-offline-copies="">
      {copies.map(copy => (
        <section
          aria-label={`Offline copy of ${copy.machineName}`}
          data-agenda-offline-copy={copy.daemonId}
          key={copy.daemonId}
        >
          <p className="fy-shell-line fy-shell-line--info" data-offline-copy="" role="status">
            {offlineCopyLine(copy.savedAt)}
          </p>
          {copy.items.length === 0 ? (
            <p className="m-0 text-muted">Nothing was waiting on {copy.machineName} then.</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {copy.items.map(item => (
                <li
                  data-agenda-offline-item={`${item.ferretId}/${item.id}`}
                  data-agenda-row={`offline:${item.ferretId}/${item.id}`}
                  key={`${item.ferretId}/${item.id}`}
                >
                  <strong>{item.title}</strong>
                  {item.body === '' ? null : <p className="m-0 text-muted">{item.body}</p>}
                  {item.options.length === 0 ? null : (
                    <p className="m-0 text-muted">Options: {item.options.join(' · ')}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
