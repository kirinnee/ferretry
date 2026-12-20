/**
 * THE PHONE'S TAB GRID: every open tab as a card, two to a row, one tap to switch and a ✕ on the card to close it. The row of
 * chips stays the quick switch; the grid is the overview, for when a ferret opened more tabs than a thumb-wide row can show.
 * It draws what the workspace store lists and closes through the same `onClose` as the row, so a card's ✕ and a chip's ✕ are
 * one act (the plugin's own close, ask included) and a second press while it runs does nothing.
 */
import { X } from 'lucide-react';
import { useId } from 'react';
import { BottomSheet } from '../ui/bottom-sheet.tsx';
import { CHAT_TAB, type PhoneTab } from './ferret-workspace-model.ts';

export interface InstanceTabGridProps {
  readonly open: boolean;
  readonly tabs: readonly PhoneTab[];
  readonly active: string;
  readonly closing: ReadonlySet<string>;
  readonly onSelect: (key: string) => void;
  readonly onClose: (key: string) => void;
  readonly onDismiss: () => void;
}
export function InstanceTabGrid({ open, tabs, active, closing, onSelect, onClose, onDismiss }: InstanceTabGridProps) {
  const heading = useId();
  return (
    <BottomSheet
      id="instance-tab-grid"
      open={open}
      onClose={onDismiss}
      labelledBy={heading}
      closeLabel="Close tab grid"
      panelClassName="gap-sm p-md pb-6"
    >
      <h2 id={heading} className="m-0 text-row font-semibold text-fg">
        Open tabs
      </h2>
      <ul className="m-0 grid min-h-0 list-none grid-cols-2 gap-2 overflow-y-auto p-0" data-instance-grid="">
        {tabs.map(tab => {
          const selected = tab.key === active;
          return (
            <li
              key={tab.key}
              className="relative flex min-h-[4.75rem] min-w-0 rounded-control border border-border-soft bg-surface"
              data-instance-card={tab.key}
              data-ended={tab.state === 'ended' ? '' : undefined}
              style={{ background: selected ? 'var(--select-fill)' : undefined }}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col items-start justify-start gap-0.5 rounded-control p-2 pr-11 text-left"
                aria-current={selected ? 'true' : undefined}
                onClick={() => {
                  onSelect(tab.key);
                  onDismiss();
                }}
              >
                <span className="line-clamp-2 w-full break-words text-row text-fg">{tab.label}</span>
                {tab.opener === undefined ? null : (
                  <span className="w-full truncate text-meta text-muted">Opened by {tab.opener}</span>
                )}
                {tab.inUse === true || tab.state === 'ended' ? (
                  <span className="flex gap-1 text-meta text-muted" data-instance-status="">
                    {tab.inUse === true ? <span className="text-ok">in use</span> : null}
                    {tab.state === 'ended' ? (
                      <span className="rounded-control border border-border-soft px-1">ended</span>
                    ) : null}
                  </span>
                ) : null}
              </button>
              {tab.key === CHAT_TAB ? null : (
                <button
                  type="button"
                  aria-label={`Close ${tab.label}`}
                  disabled={closing.has(tab.key)}
                  className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-control text-muted"
                  data-grid-close={tab.key}
                  onClick={() => onClose(tab.key)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </BottomSheet>
  );
}
