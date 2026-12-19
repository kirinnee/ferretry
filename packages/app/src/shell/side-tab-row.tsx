/** A single thin row: one tab for each open instance and + for opening another. */
import { Plus, X } from 'lucide-react';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '../ui/context-menu.tsx';
import { useInputModality } from '../ui/hooks/use-input-modality.ts';
import { type NewTabChoice, nextTab, type PhoneTab, phoneChipId } from './ferret-workspace-model.ts';

/** No module state remains; kept for existing scene reset callers. */
export const forgetSideTabs = (): void => {};
export interface SideTabRowProps {
  readonly rowId: string;
  readonly tabs: readonly PhoneTab[];
  readonly active: string;
  readonly onSelect: (key: string) => void;
  readonly onClose?: (key: string) => Promise<void>;
  readonly choices: readonly NewTabChoice[];
  readonly onChoose: (choice: NewTabChoice) => void;
  readonly label?: string;
}
export function SideTabRow({
  rowId,
  tabs,
  active,
  onSelect,
  onClose,
  choices,
  onChoose,
  label = 'Side panel tabs',
}: SideTabRowProps) {
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const pills = useRef(new Map<string, HTMLDivElement>());
  const row = useRef<HTMLDivElement | null>(null);
  const plus = useRef<HTMLButtonElement | null>(null);
  const { touchAffected } = useInputModality();
  const [anchor, setAnchor] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const reveal = (): void => pills.current.get(active)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    reveal();
    if (row.current === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row.current);
    const pill = pills.current.get(active);
    if (pill !== undefined) observer.observe(pill);
    return () => observer.disconnect();
  }, [active]);
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = nextTab(tabs, event.currentTarget.dataset.phoneChip ?? active, event.key);
    if (next === null) return;
    event.preventDefault();
    onSelect(next);
    chips.current.get(next)?.focus();
  };
  const close = async (key: string): Promise<void> => {
    if (closing.has(key)) return;
    setClosing(current => new Set([...current, key]));
    try {
      await onClose?.(key);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not close the tab.');
    } finally {
      setClosing(current => new Set([...current].filter(item => item !== key)));
    }
  };
  const primary = (choice: NewTabChoice): boolean =>
    ['new-terminal', 'new-browser', 'open-file'].includes(choice.id) ||
    ['Queue', 'Warden', 'MCP'].includes(choice.label);
  const items: ContextMenuItem[] = choices
    .filter(choice => (more ? !primary(choice) : primary(choice)))
    .map(choice => ({
      key: choice.id,
      label: choice.label,
      onSelect: () => onChoose(choice),
    }));
  if (choices.some(choice => !primary(choice)))
    items.push({
      key: 'more-panels',
      label: more ? 'Back' : 'More panels…',
      separatorBefore: true,
      onSelect: () => {
        setMore(!more);
        setAnchor(anchor);
      },
    });
  return (
    <div className="min-w-0 shrink-0 border-b border-border-soft bg-surface" data-side-tab-row="" data-phone-tab-row="">
      <div className="relative flex min-w-0 items-center gap-1.5 px-1 py-0.5">
        <div
          role="tablist"
          aria-label={label}
          aria-orientation="horizontal"
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] max-md:-my-2 max-md:py-2"
          data-tab-list=""
          ref={row}
        >
          {tabs.map(tab => (
            <div
              key={tab.key}
              className="flex shrink-0 items-center rounded-control"
              data-instance-pill={tab.key}
              ref={element => {
                if (element === null) pills.current.delete(tab.key);
                else pills.current.set(tab.key, element);
              }}
              style={{ background: tab.key === active ? 'var(--select-fill)' : undefined }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.key === active}
                id={phoneChipId(rowId, tab.key)}
                data-phone-chip={tab.key}
                className="kt-tab max-w-[14rem] shrink-0"
                tabIndex={tab.key === active ? 0 : -1}
                title={tab.label}
                onClick={() => onSelect(tab.key)}
                onKeyDown={onKeyDown}
                ref={element => {
                  if (element === null) chips.current.delete(tab.key);
                  else chips.current.set(tab.key, element);
                }}
              >
                <span className="truncate">{tab.label}</span>
              </button>
              {onClose === undefined || tab.key === 'chat' ? null : (
                <button
                  type="button"
                  aria-label={`Close ${tab.label}`}
                  disabled={closing.has(tab.key)}
                  className="kt-tab w-6 shrink-0 justify-center !px-0 max-md:-my-2 max-md:!h-11 max-md:!w-11"
                  onClick={() => void close(tab.key)}
                  data-close-instance={tab.key}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        </div>
        {choices.length === 0 ? null : (
          <button
            type="button"
            className="kt-tab sticky right-0 shrink-0 !px-2"
            aria-label="New tab"
            aria-haspopup="menu"
            aria-expanded={anchor !== null}
            data-phone-new-tab=""
            ref={plus}
            onClick={() => {
              setMore(false);
              const box = plus.current?.getBoundingClientRect();
              setAnchor({ x: box?.right ?? 0, y: box?.bottom ?? 0 });
            }}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {problem === null ? null : (
        <p role="alert" className="m-0 px-2 text-meta text-err">
          {problem}
        </p>
      )}
      <ContextMenu
        key={more ? 'more' : 'new'}
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="New tab"
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        touch={touchAffected}
        triggerRef={plus}
        items={items}
      />
    </div>
  );
}
