/**
 * WHERE THE PAGE SAYS WHAT CAME OF AN ACT (`page-line-store.ts`): one short column under the title, in the look the ferret
 * menu's notes always had. The frame mounts it once; it is drawn in the document's body, above every menu, drawer and sheet, so
 * a surface that shuts takes nothing with it. At the top on purpose: the message box, the bottom bar and the phone's keyboard are
 * at the foot of the page, and a line never covers them.
 *
 * The region is ALWAYS mounted, empty when there is nothing to say, so a screen reader hears an answer that arrives; a refusal
 * is an alert of its own.
 */
import { CircleAlert, X } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { daemonHomeHref } from '../router/routes.ts';
import { cn } from './lib/class-names.ts';
import { PAGE_ANSWER_MS, type PageLine, pageLines } from './page-line-store.ts';

const chatHref = (daemon: string, ferret: string): string =>
  `${daemonHomeHref(daemon)}/ferrets/${encodeURIComponent(ferret)}/chat`;

/** The ferret's name, as a way to it. A plain link: the shell takes the click (`in-app-links.tsx`) and asks before unsaved words are left. */
function Whose({ line }: { readonly line: PageLine }) {
  const name = line.name ?? 'A ferret';
  if (line.ferret === undefined) return null;
  if (line.daemon === undefined) return <strong>{name}</strong>;
  return (
    <a className="font-semibold underline underline-offset-2" href={chatHref(line.daemon, line.ferret)}>
      {name}
    </a>
  );
}

function Line({ line, answerMs }: { readonly line: PageLine; readonly answerMs: number }) {
  const refused = line.kind === 'refused';
  const leaves = !refused && line.stays !== true;
  useEffect(() => {
    if (!leaves) return;
    const timer = setTimeout(() => pageLines.leave(line.serial), answerMs);
    return () => clearTimeout(timer);
  }, [leaves, line.serial, answerMs]);
  return (
    <div
      className={cn(
        'pointer-events-auto flex items-center gap-2 rounded-control border bg-surface py-1 pr-1 pl-3 text-ui text-fg shadow-popover',
        refused ? 'border-err-border' : 'border-accent-border',
      )}
      data-page-line={line.kind}
      {...(refused ? { role: 'alert' } : {})}
    >
      {refused ? <CircleAlert aria-hidden="true" className="shrink-0 text-err" size={16} /> : null}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p className="m-0" data-page-line-words="">
          <Whose line={line} />
          {line.says}
        </p>
        {line.detail === undefined ? null : (
          <details>
            <summary>Details</summary>
            <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-meta">{line.detail}</pre>
          </details>
        )}
      </div>
      <button
        aria-label="Dismiss"
        className="kt-btn h-11 w-11 shrink-0 p-0"
        onClick={() => {
          pageLines.leave(line.serial);
          line.onDismiss?.();
        }}
        type="button"
      >
        <X aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

export function PageLines({ answerMs = PAGE_ANSWER_MS }: { readonly answerMs?: number }) {
  const lines = useSyncExternalStore(pageLines.subscribe, pageLines.read, pageLines.read);
  return createPortal(
    <div
      aria-atomic="false"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 top-[calc(var(--app-top,0px)+env(safe-area-inset-top,0px)+3.5rem)] z-[65] mx-auto flex max-h-[calc(var(--app-h,100dvh)*0.4)] max-w-[480px] flex-col gap-2 overflow-y-auto"
      data-page-lines=""
    >
      {lines.map(line => (
        <Line answerMs={answerMs} key={line.serial} line={line} />
      ))}
    </div>,
    document.body,
  );
}
