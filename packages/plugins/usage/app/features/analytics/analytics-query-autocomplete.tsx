/** The query box: a textarea that is one logical line, with grammar-aware suggestions under it. */
import { Loading } from '@ferretry/app/ui';
import { Search, SearchX, ShieldAlert } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type AnalyticsCompletion,
  type AnalyticsCompletionSources,
  analyticsCompletions,
} from './analytics-query-complete.ts';

export type AnalyticsAutocompleteStatus = 'ready' | 'loading' | 'error';
export type AnalyticsAutocompleteAction =
  | { readonly type: 'ignore' }
  | { readonly type: 'close' }
  | { readonly type: 'run' }
  | { readonly type: 'navigate'; readonly index: number }
  | { readonly type: 'accept'; readonly index: number };

export const nextAnalyticsCompletionIndex = (count: number, current: number, direction: 1 | -1): number =>
  count <= 0 ? -1 : current < 0 ? (direction === 1 ? 0 : count - 1) : (current + direction + count) % count;

export const analyticsAutocompleteKeyAction = (
  key: string,
  state: { readonly open: boolean; readonly count: number; readonly activeIndex: number; readonly composing?: boolean },
): AnalyticsAutocompleteAction => {
  const ignore = { type: 'ignore' } as const;
  if (state.composing) return ignore;
  const usable = state.open && state.count > 0;
  const accept = usable && state.activeIndex >= 0 ? ({ type: 'accept', index: state.activeIndex } as const) : undefined;
  if (key === 'Escape') return state.open ? { type: 'close' } : ignore;
  if (key === 'Tab') return accept ?? ignore;
  if (key === 'Enter') return accept ?? { type: 'run' };
  if ((key === 'ArrowDown' || key === 'ArrowUp') && usable)
    return {
      type: 'navigate',
      index: nextAnalyticsCompletionIndex(state.count, state.activeIndex, key === 'ArrowDown' ? 1 : -1),
    };
  return ignore;
};

export const applyAnalyticsCompletion = (
  value: string,
  range: { readonly start: number; readonly end: number },
  replacement: string,
) => {
  const start = Math.max(0, Math.min(value.length, range.start));
  const end = Math.max(start, Math.min(value.length, range.end));
  const caret = start + replacement.length;
  return {
    value: `${value.slice(0, start)}${replacement}${value.slice(end)}`,
    selection: { start: caret, end: caret },
  };
};

export type ValueCacheEntry =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly values: readonly string[] }
  | { readonly status: 'error'; readonly error: string };

/** Loads each label's values once; every change is published as a snapshot. */
export const createLabelValueCache = (
  load: (label: string) => Promise<readonly string[]>,
  notify: (snapshot: ReadonlyMap<string, ValueCacheEntry>) => void,
) => {
  const entries = new Map<string, ValueCacheEntry>();
  const publish = (label: string, entry: ValueCacheEntry) => {
    entries.set(label, entry);
    notify(new Map(entries));
  };
  return {
    entry: (label: string) => entries.get(label),
    async request(label: string): Promise<void> {
      if (entries.has(label)) return;
      publish(label, { status: 'loading' });
      try {
        publish(label, { status: 'ready', values: await load(label) });
      } catch (error) {
        publish(label, { status: 'error', error: error instanceof Error ? error.message : String(error) });
      }
    },
  };
};

const CONTEXT_LABEL = {
  aggregation: 'Aggregation',
  clause: 'Next clause',
  'grouping-label': 'Group by label',
  'matcher-label': 'Filter label',
  'matcher-value': 'Filter value',
  metric: 'Metric',
  range: 'Time range',
} as const;

const NOTE_ROW = 'flex min-h-[44px] items-center gap-sm px-control-x py-row-y text-meta';

export function AnalyticsCompletionList({
  open,
  status,
  candidates,
  activeIndex,
  listboxId,
  context,
  notice,
  error,
  onAccept,
}: {
  readonly open: boolean;
  readonly status: AnalyticsAutocompleteStatus;
  readonly candidates: readonly AnalyticsCompletion[];
  readonly activeIndex: number;
  readonly listboxId: string;
  readonly context: keyof typeof CONTEXT_LABEL;
  readonly notice?: string;
  readonly error?: string;
  readonly onAccept: (index: number) => void;
}) {
  if (!open) return null;
  const spoken =
    status === 'loading'
      ? 'Loading label values'
      : status === 'error'
        ? 'Label values unavailable'
        : candidates.length
          ? `${candidates.length} insights suggestions`
          : 'No matching insights suggestions';
  return (
    <div
      className="kt-popover absolute inset-x-0 top-[calc(100%+var(--gap-xs))] z-40 overflow-hidden"
      data-analytics-autocomplete={CONTEXT_LABEL[context]}
    >
      <div className="flex min-h-[34px] items-center border-b border-border-soft bg-surface-2 px-control-x py-1">
        <span className="min-w-0 flex-1 truncate text-meta font-semibold uppercase tracking-label text-fg-soft">
          {CONTEXT_LABEL[context]}
        </span>
      </div>
      <div className="relative max-h-[min(240px,max(88px,calc(var(--app-h,100dvh)*0.3)))] overflow-y-auto overscroll-contain scroll-thin [touch-action:pan-y]">
        {status === 'loading' && <Loading kind="bar" label="Loading values…" />}
        {status === 'error' && (
          <div className={`${NOTE_ROW} text-err`} role="alert">
            <ShieldAlert size={15} aria-hidden="true" />
            {error ?? 'Label values unavailable'}
          </div>
        )}
        {status === 'ready' && candidates.length === 0 && (
          <div className={`${NOTE_ROW} text-muted`} role="status">
            <SearchX size={15} aria-hidden="true" />
            {notice ?? 'No matching insights suggestions'}
          </div>
        )}
        {status === 'ready' && candidates.length > 0 && (
          <div id={listboxId} role="listbox" aria-label="Insights query suggestions">
            {candidates.map((candidate, index) => (
              <CompletionRow
                key={candidate.id}
                candidate={candidate}
                index={index}
                active={index === activeIndex}
                optionId={`${listboxId}-option-${index}`}
                onAccept={onAccept}
              />
            ))}
          </div>
        )}
      </div>
      {notice && candidates.length > 0 && (
        <div
          className="border-t border-border-soft bg-warn-bg px-control-x py-1 text-2xs leading-base text-warn"
          role="status"
        >
          {notice}
        </div>
      )}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {spoken}
      </span>
    </div>
  );
}

/** A row accepts only the pointer that went down on it, so a scroll that ends over it picks nothing. */
function CompletionRow({
  candidate,
  index,
  active,
  optionId,
  onAccept,
}: {
  readonly candidate: AnalyticsCompletion;
  readonly index: number;
  readonly active: boolean;
  readonly optionId: string;
  readonly onAccept: (index: number) => void;
}) {
  const pointer = useRef<number | null>(null);
  return (
    <div
      id={optionId}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      data-active={active || undefined}
      className={`group flex min-h-[44px] w-full cursor-pointer select-none items-center gap-sm px-control-x py-row-y text-left text-fg outline-none hover:bg-hover-fill${active ? ' bg-select-fill' : ''}`}
      onPointerDown={event => {
        pointer.current = event.pointerId;
        event.preventDefault();
      }}
      onPointerUp={event => {
        if (pointer.current === event.pointerId) onAccept(index);
        pointer.current = null;
      }}
      onPointerCancel={() => {
        pointer.current = null;
      }}
    >
      <span className="min-w-0 flex-1 leading-tight">
        <span className="mono block truncate font-medium text-current">{candidate.label}</span>
        {candidate.detail && <span className="block truncate text-meta text-muted">{candidate.detail}</span>}
      </span>
      <span className="mono shrink-0 rounded-badge border border-border-soft bg-surface px-badge-x py-px text-2xs text-faint">
        {candidate.kind}
      </span>
    </div>
  );
}

const oneLine = (text: string): string => text.replace(/\r?\n/g, ' ');

export function AnalyticsQueryAutocomplete({
  value,
  onValueChange,
  onRun,
  inputId,
  placeholder = 'sum by (model)',
  disabled,
  sources,
  loadValues,
}: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onRun: () => void;
  readonly inputId?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly sources?: Pick<AnalyticsCompletionSources, 'treeIds'>;
  readonly loadValues: (label: string) => Promise<readonly string[]>;
}) {
  const listboxId = `analytics-completions-${useId().replace(/:/g, '')}`;
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [focused, setFocused] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [cache, setCache] = useState<ReadonlyMap<string, ValueCacheEntry>>(new Map());
  /** The selection to restore once the controlled value has committed. */
  const pending = useRef<{ readonly expected: string; readonly start: number; readonly end: number } | null>(null);
  const values = useMemo(() => createLabelValueCache(loadValues, setCache), [loadValues]);
  const result = useMemo(
    () =>
      analyticsCompletions(value, caret, {
        valuesFor: label => {
          const entry = cache.get(label);
          return entry?.status === 'ready' ? entry.values : undefined;
        },
        treeIds: sources?.treeIds,
      }),
    [cache, caret, sources?.treeIds, value],
  );
  const entry = result.pendingValueLabel ? cache.get(result.pendingValueLabel) : undefined;
  const status: AnalyticsAutocompleteStatus =
    entry?.status === 'error' ? 'error' : result.pendingValueLabel ? 'loading' : 'ready';
  useEffect(() => {
    if (result.pendingValueLabel) void values.request(result.pendingValueLabel);
  }, [result.pendingValueLabel, values]);
  const candidates = result.candidates;
  const bounded = candidates.length ? Math.min(Math.max(activeIndex, 0), candidates.length - 1) : -1;
  const open = focused && !disabled && dismissedAt !== caret;
  useLayoutEffect(() => {
    const next = pending.current;
    const input = inputRef.current;
    if (!next || !input || next.expected !== value || input.value !== value) return;
    pending.current = null;
    input.setSelectionRange(next.start, next.end);
    setCaret(next.end);
  }, [value]);
  const accept = (index: number) => {
    const candidate = candidates[index];
    if (!candidate) return;
    const next = applyAnalyticsCompletion(value, result.replaceRange, candidate.replacement);
    pending.current = { expected: next.value, ...next.selection };
    setActiveIndex(0);
    setDismissedAt(null);
    onValueChange(next.value);
  };
  const syncCaret = (input: HTMLTextAreaElement) => setCaret(input.selectionStart ?? input.value.length);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const action = analyticsAutocompleteKeyAction(event.key, {
      open,
      count: candidates.length,
      activeIndex: bounded,
      composing: event.nativeEvent.isComposing,
    });
    if (action.type === 'ignore') return;
    event.preventDefault();
    if (action.type === 'run') {
      setDismissedAt(caret);
      onRun();
    } else if (action.type === 'close') setDismissedAt(caret);
    else if (action.type === 'navigate') setActiveIndex(action.index);
    else accept(action.index);
  };
  return (
    <span className="relative min-w-0 flex-1">
      <Search
        size={15}
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-[22px] z-10 -translate-y-1/2 text-faint"
      />
      <textarea
        id={inputId}
        ref={inputRef}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open && candidates.length ? listboxId : undefined}
        aria-activedescendant={open && bounded >= 0 ? `${listboxId}-option-${bounded}` : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        // `!` because `.kt-input` sets its padding after the utilities layer, so a plain `pl-9` lost to it. On a phone the
        // query wraps (the box grows with `field-sizing`) instead of clipping its tail behind the Run button.
        className="kt-input mono block min-h-[44px] w-full resize-none whitespace-pre-wrap [overflow-wrap:anywhere] !pl-9 !pr-3 [field-sizing:content]"
        rows={2}
        value={value}
        placeholder={placeholder}
        onChange={event => {
          const input = event.currentTarget;
          const normalised = oneLine(input.value);
          // Applying the normalised value drops the caret at the end: re-seat it after what was typed or pasted.
          if (normalised !== input.value)
            pending.current = {
              expected: normalised,
              start: oneLine(input.value.slice(0, input.selectionStart)).length,
              end: oneLine(input.value.slice(0, input.selectionEnd)).length,
            };
          setActiveIndex(0);
          setDismissedAt(null);
          onValueChange(normalised);
          syncCaret(input);
        }}
        onSelect={event => syncCaret(event.currentTarget)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
      />
      <AnalyticsCompletionList
        open={open}
        status={status}
        candidates={candidates}
        activeIndex={bounded}
        listboxId={listboxId}
        context={result.context}
        notice={result.notice}
        error={entry?.status === 'error' ? entry.error : undefined}
        onAccept={accept}
      />
    </span>
  );
}
