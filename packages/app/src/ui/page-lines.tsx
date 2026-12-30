/**
 * WHERE THE PAGE SAYS WHAT CAME OF AN ACT (`page-line-store.ts`): one short column under the title, in the look the ferret
 * menu's notes always had. The frame mounts it once; it is drawn in the document's body, above every menu, drawer and sheet, so
 * a surface that shuts takes nothing with it. At the top on purpose: the message box, the bottom bar and the phone's keyboard are
 * at the foot of the page, and a line never covers them. A line that asks for the foot (`at`) stands in the place an open item offers right above its
 * message box, so the arrows of its head stay free; the region under the title still says it to a screen reader.
 *
 * The region is ALWAYS mounted, empty when there is nothing to say, so a screen reader hears an answer that arrives; a refusal
 * is an alert of its own.
 */
import { CircleAlert, X } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { usePageStripPlace } from '../shell/page-strip.tsx';
import { daemonHomeHref } from '../router/routes.ts';
import { cn } from './lib/class-names.ts';
import { Button } from './primitives.tsx';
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

/** An answer's own time. It is kept apart from where the line is drawn: a line that moves to the next item's foot does not start again. */
function Leaves({ line, answerMs }: { readonly line: PageLine; readonly answerMs: number }) {
  const leaves = line.kind !== 'refused' && line.stays !== true;
  const stayMs = line.leavesAfterMs ?? answerMs;
  useEffect(() => {
    if (!leaves) return;
    const timer = setTimeout(() => pageLines.leave(line.serial), stayMs);
    return () => clearTimeout(timer);
  }, [leaves, line.serial, stayMs]);
  return null;
}

function Line({
  line,
  machine,
}: {
  readonly line: PageLine;
  /** Said first when the line is not about the machine on screen. */
  readonly machine: string | null;
}) {
  const refused = line.kind === 'refused';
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
          {machine === null ? null : `On ${machine}: `}
          {line.before}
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
      {line.press === undefined ? null : (
        <Button className="h-11 shrink-0" data-page-line-press="" onClick={line.press.run} type="button">
          {line.press.label}
        </Button>
      )}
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

export function PageLines({
  answerMs = PAGE_ANSWER_MS,
  whereIs = () => null,
}: {
  readonly answerMs?: number;
  /** What to call a line's machine: a name to say with it, `null` for none (the one on screen), `undefined` when it is gone. */
  readonly whereIs?: (daemon: string) => string | null | undefined;
}) {
  const said = useSyncExternalStore(pageLines.subscribe, pageLines.read, pageLines.read);
  const lines = said.map(line => ({ line, machine: line.daemon === undefined ? null : whereIs(line.daemon) }));
  // What a machine said that this device may no longer ask is not drawn again, and does not come back with a new pairing.
  useEffect(() => {
    for (const { line, machine } of lines) if (machine === undefined) pageLines.leave(line.serial);
  });
  const foot = usePageStripPlace();
  const here = lines.flatMap(({ line, machine }) => (machine === undefined ? [] : [{ line, machine }]));
  const atFoot = foot === null ? [] : here.filter(({ line }) => line.at === 'foot');
  return (
    <>
      {here.map(({ line }) => (
        <Leaves answerMs={answerMs} key={line.serial} line={line} />
      ))}
      {createPortal(
        <div
          aria-atomic="false"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 top-[calc(var(--app-top,0px)+env(safe-area-inset-top,0px)+3.5rem)] z-[65] mx-auto flex max-h-[calc(var(--app-h,100dvh)*0.4)] max-w-[512px] flex-col gap-2 overflow-y-auto px-4 pb-8"
          data-page-lines=""
        >
          {here.map(({ line, machine }) =>
            atFoot.some(each => each.line === line) ? (
              <p className="sr-only" key={line.serial}>
                {machine === null ? null : `On ${machine}: `}
                {line.ferret === undefined ? null : (line.name ?? 'A ferret')}
                {line.says}
              </p>
            ) : (
              <Line key={line.serial} line={line} machine={machine} />
            ),
          )}
        </div>,
        document.body,
      )}
      {foot === null || atFoot.length === 0
        ? null
        : createPortal(
            <div className="fy-page-foot-lines" data-page-foot-lines="">
              {atFoot.map(({ line, machine }) => (
                <Line key={line.serial} line={line} machine={machine} />
              ))}
            </div>,
            foot,
          )}
    </>
  );
}
