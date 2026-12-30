/**
 * The Warden's own open machine notices (disk or memory pressure ...) on the Warden page: what is wrong, and what a person can do.
 * They are the same asks the Inbox holds, read from the status, so this list can only say what the Inbox says. Nothing when none is open.
 */

import { AlertTriangle } from 'lucide-react';
import { WorkProse } from '../../ui.ts';
import type { WardenOpenNotice } from '../../wire.ts';

export function OpenNotices({ notices }: { readonly notices: readonly WardenOpenNotice[] | undefined }) {
  if (notices === undefined || notices.length === 0) return null;
  return (
    <ul className="m-0 flex min-w-0 list-none flex-col gap-xs p-0" aria-label="Warden notices" data-warden-notices="">
      {notices.map(notice => (
        <li
          key={notice.id}
          className="flex min-w-0 items-start gap-sm rounded-lg border border-border-strong bg-warn-bg px-3 py-2 text-meta leading-base"
          data-warden-notice=""
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
          <div className="min-w-0 break-words">
            <span className="font-semibold text-fg">{notice.title}</span>
            {/* Drawn as the item draws it: it may name a pull request as a link. */}
            {notice.howToResolve === '' ? null : <WorkProse className="text-muted" text={notice.howToResolve} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
