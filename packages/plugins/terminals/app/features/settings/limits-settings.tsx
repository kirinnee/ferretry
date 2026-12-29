/**
 * SETTINGS › FERRET LIMITS: what the machine keeps back for itself, and whether that is working.
 *
 * READ-ONLY, ON PURPOSE. The limits are the machine's `limits.yaml` like every other setting, and the daemon holds a change
 * that RAISES a limit for the owner to confirm — so this panel carries no second editor that could be a way round that. It
 * shows the daemon's own plain-words lines (the same ones `fy daemon status` prints, which already say which ferrets are
 * slowed or were stopped for memory), a badge, and where to change it.
 *
 * Plain words: no kernel vocabulary reaches this panel. The daemon writes the sentences; this draws them.
 */

import { SettingGroup, useMachineAway, useRead } from '@ferretry/app';
import { browserClipboardWriter, CopyButton, Loading, WaitsForYourOk } from '@ferretry/app/ui';
import { CircleAlert, Gauge, ShieldCheck } from 'lucide-react';
import type { LimitsPanelView } from '../../../contract/index.ts';
import type { TerminalsApi } from '../../lib/plugin-client.ts';

/** The badge: whether limits are doing their job on this machine. */
export const limitsBadge = (view: LimitsPanelView): { readonly text: string; readonly good: boolean } => {
  if (!view.switchedOn) return { text: 'switched off', good: false };
  if (view.enforcement === 'cgroups') return { text: 'enforced', good: true };
  if (view.enforcement === 'priority') return { text: 'priority only', good: true };
  return { text: 'not enforced', good: false };
};

/** The sentence under the badge: only what is true of this computer now. */
const topLine = (view: LimitsPanelView): string => {
  if (!view.switchedOn)
    return 'Limits are switched off: ferrets may take all of this computer. If its memory fills up, Ferretry may not answer until some is free again.';
  return view.noMemoryLimit === undefined
    ? 'Ferrets are kept below what you can really spend, so this machine’s daemon stays quick to answer even when the ferrets are busy. A guard against accidents, not a lock.'
    : 'Limits are on, but this computer cannot keep them.';
};

/** The lines under "What is in force"; the ones the block above already says are not said twice. */
const linesOf = (view: LimitsPanelView): readonly string[] => {
  const it = view.noMemoryLimit;
  return it === undefined
    ? view.lines
    : view.lines.slice(3 + [it.also, it.order].filter(part => part !== undefined).length);
};

/** Limits are on and cannot be kept: that, why, and the one command that helps, alone on its line. */
function NoMemoryLimit({ it }: { readonly it: NonNullable<LimitsPanelView['noMemoryLimit']> }) {
  return (
    <div className="mb-8 flex min-w-0 flex-col gap-4 px-1" data-no-memory-limit="">
      <div>
        <p className="m-0 text-ui font-semibold leading-base text-fg">Ferrets have no memory limit on this computer.</p>
        <p className="m-0 mt-1 break-words text-meta leading-base text-muted">
          {it.because.charAt(0).toUpperCase() + it.because.slice(1)}
        </p>
      </div>
      <div>
        <p className="m-0 text-cell leading-base text-fg">{it.say}</p>
        {it.command === undefined ? null : (
          <div className="mt-1 flex min-w-0 items-center gap-2">
            <code className="min-w-0 break-words rounded-control bg-surface-2 px-2 py-1 font-mono text-cell text-fg">
              {it.command}
            </code>
            <CopyButton label="Copy the command" text={it.command} touch write={browserClipboardWriter()} />
          </div>
        )}
        {it.also === undefined ? null : <p className="m-0 mt-1 text-meta leading-base text-muted">{it.also}</p>}
      </div>
      {it.order === undefined ? null : <p className="m-0 text-cell leading-base text-muted">{it.order}</p>}
    </div>
  );
}

function LimitsCard({ view }: { readonly view: LimitsPanelView }) {
  const badge = limitsBadge(view);
  const lines = linesOf(view);
  return (
    <section aria-label="Ferret limits" className="min-w-0" data-testid="limits-card">
      <div className="flex flex-wrap items-center gap-2 px-1">
        <ShieldCheck aria-hidden="true" className="text-accent" size={16} />
        <span
          className={
            badge.good
              ? 'rounded-control bg-ok-bg px-2 py-0.5 text-meta font-medium text-ok'
              : 'rounded-control bg-warn-bg px-2 py-0.5 text-meta font-medium text-warn'
          }
          data-limits-badge=""
        >
          {badge.text}
        </span>
      </div>
      <p className="mb-8 mt-1 px-1 text-cell leading-base text-muted">{topLine(view)}</p>
      {view.noMemoryLimit === undefined ? null : <NoMemoryLimit it={view.noMemoryLimit} />}
      {lines.length === 0 ? null : (
        <SettingGroup label="What is in force">
          {/* Two to a line when the PANEL (not the window) has room: the `li` is the container, its list the grid. */}
          <li className="min-w-0 [container-type:inline-size]">
            <ul
              className={
                'm-0 grid min-w-0 list-none grid-cols-1 p-0 [&>li+li]:border-t [&>li+li]:border-border ' +
                '[@container(min-width:640px)]:grid-cols-2 [@container(min-width:640px)]:gap-x-8 ' +
                '[@container(min-width:640px)]:[&>li:nth-child(2)]:border-t-0'
              }
            >
              {lines.map(line => (
                <li
                  className="flex min-h-[44px] min-w-0 items-start gap-1.5 py-2 pl-panel pr-1 text-ui leading-base text-fg"
                  key={line}
                >
                  <Gauge aria-hidden="true" className="mt-0.5 shrink-0 text-muted" size={14} />
                  <span className="min-w-0 break-words">{line}</span>
                </li>
              ))}
            </ul>
          </li>
        </SettingGroup>
      )}
      {view.warnings.length === 0 ? null : (
        <div className="mb-8 flex flex-col gap-2">
          {view.warnings.map(warning => (
            <p
              className="m-0 rounded-panel border border-warn-border bg-warn-bg px-panel py-2 text-meta leading-base text-warn"
              key={warning}
              role="alert"
            >
              <CircleAlert aria-hidden="true" className="mr-1 inline" size={14} />
              {warning}
            </p>
          ))}
        </div>
      )}
      <p className="m-0 px-1 text-meta leading-base text-muted">
        To change a limit, edit <code className="font-mono text-fg">{view.file}</code> in Settings › Files.
      </p>
      <p className="m-0 px-1 text-meta leading-base text-muted">
        A change that tightens a limit applies at once; one that raises a limit, or switches limits off, waits for your
        OK first. Ferrets already running keep the limits they started with.
      </p>
    </section>
  );
}

export function LimitsSurface({
  api,
  daemon = '',
}: {
  readonly api: Pick<TerminalsApi, 'limits'>;
  /** The machine this page reads: once it is away the shell's line says so and no loader turns under it. */
  readonly daemon?: string;
}) {
  const { value: view, error, refresh } = useRead(call => api.limits(call), [api]);
  // Away: the shell's line says so and no loader turns; what was read stays, and is read again behind it when the machine is back.
  const away = useMachineAway(daemon, () => void refresh());
  if (view !== undefined)
    return (
      <>
        <WaitsForYourOk daemon={daemon} file="limits.yaml" onAnswered={() => void refresh()} />
        <LimitsCard view={view} />
      </>
    );
  if (error === undefined) return away ? null : <Loading kind="panel" label="Reading ferret limits…" />;
  return (
    <section aria-label="Ferret limits unavailable" className="kt-panel p-panel" role="status">
      <h3 className="m-0 text-row font-semibold text-fg">Ferret limits unavailable</h3>
      <p className="mb-0 mt-1 text-cell leading-base text-muted">
        This daemon did not say what limits are in force. Ferretry will not assume they are on or off.{' '}
        {error instanceof Error ? error.message : String(error)}
      </p>
    </section>
  );
}
