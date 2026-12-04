import { offlineCopyLine } from './pst-clock.ts';

/** The one line over a chat drawn from the offline copy: it goes when the live read lands. */
export function OfflineCopyNote({ savedAt }: { readonly savedAt: number }) {
  return (
    <p className="fy-shell-line fy-shell-line--info" data-offline-copy="" role="status">
      {offlineCopyLine(savedAt)}
    </p>
  );
}
