import { StaleMark } from '@ferretry/app/ui';
import type { HeldMachineRows } from './held-rows.ts';

/**
 * What the Inbox draws of a machine it has no live read of yet: the open items this device held of it, drawn at once, under
 * the "As of" mark when they are old. READ ONLY — an answer given from a held row would be to an ask that may have
 * changed, so a row carries no answer controls at all (the person answers once the live read lands, or from the ask itself
 * when it opens).
 */
export function HeldInboxList({ held, now }: { readonly held: readonly HeldMachineRows[]; readonly now: number }) {
  if (held.length === 0) return null;
  return (
    <div data-agenda-held-machines="">
      {held.map(machine => (
        <section
          aria-label={`Held rows of ${machine.machineName}`}
          data-agenda-held-machine={machine.daemonId}
          key={machine.daemonId}
        >
          <StaleMark now={now} refreshed={false} savedAt={machine.savedAt} />
          {machine.items.length === 0 ? (
            <p className="m-0 text-muted">Nothing was waiting on {machine.machineName} then.</p>
          ) : (
            <ul className="m-0 list-none p-0">
              {machine.items.map(item => (
                <li data-agenda-held-item={`${item.ferretId}/${item.id}`} key={`${item.ferretId}/${item.id}`}>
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
