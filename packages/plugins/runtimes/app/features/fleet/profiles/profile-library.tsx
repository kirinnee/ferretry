/**
 * The library a profile is filled from (R5): every component and every other profile, searchable and
 * filterable by kind. On a desktop it sits beside the contents and its rows drag in — and a contents
 * row dragged back onto it is taken out. Every row also has an **Add** button, so nothing here needs
 * a pointer. On a phone the same list opens as a picker sheet from the contents' **Add** button.
 */

import { PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { GripVertical } from 'lucide-react';
import { type DragEvent, type ReactNode, useId } from 'react';
import { createPortal } from 'react-dom';
import { COMPONENT_MCP_SLOT } from '../../../../contract/index.ts';
import { cn } from '../../../ui.ts';
import { BottomSheet, SelectBox } from '../../../ui.ts';
import { Button } from '../../../ui.ts';
import { CatalogNote } from '../components/catalog-ui.tsx';
import { currentDaemon } from '../shell/machine-route.ts';
import { filterLibrary, ITEM_KIND_WORDS, ITEM_KINDS, type ItemKind, type ProfileItem } from './profile-model.ts';

export interface LibraryFilter {
  readonly query: string;
  readonly kind: ItemKind | 'all';
  /** A section's own kinds: only these are offered (its Add), and the kind menu lists no others. */
  readonly kinds?: readonly ItemKind[];
}

export const NO_FILTER: LibraryFilter = { query: '', kind: 'all' };

/** The small mono tag naming what an item is: MCP, Skills, Profile. */
export function KindTag({ kind }: { kind: ItemKind }) {
  return (
    <span
      className="shrink-0 rounded-control bg-surface-2 px-1 font-mono text-meta font-semibold uppercase text-muted"
      data-item-kind={kind}
    >
      {ITEM_KIND_WORDS[kind]}
    </span>
  );
}

function FilterBar({
  filter,
  onFilter,
  autoFocus = false,
}: {
  filter: LibraryFilter;
  onFilter: (next: LibraryFilter) => void;
  autoFocus?: boolean;
}) {
  const search = useId();
  const kind = useId();
  const kinds = filter.kinds === undefined || filter.kinds.length === 0 ? ITEM_KINDS : filter.kinds;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <label htmlFor={search} className="sr-only">
        Search components
      </label>
      <input
        id={search}
        type="search"
        className="kt-input min-w-0 flex-[1_1_8rem]"
        placeholder="Search…"
        value={filter.query}
        // biome-ignore lint/a11y/noAutofocus: the picker sheet opens to type into; Esc closes it
        autoFocus={autoFocus}
        data-library-search=""
        onChange={event => onFilter({ ...filter, query: event.currentTarget.value })}
      />
      {kinds.length === 1 ? null : (
        <span className="contents" data-library-kind="">
          <SelectBox
            id={kind}
            className="w-auto"
            label="Filter by kind"
            value={filter.kind}
            onChange={next => onFilter({ ...filter, kind: next as LibraryFilter['kind'] })}
            options={[
              { value: 'all', label: 'All kinds' },
              ...kinds.map(each => ({ value: each, label: ITEM_KIND_WORDS[each] })),
            ]}
          />
        </span>
      )}
    </div>
  );
}

export interface LibraryProps {
  readonly items: readonly ProfileItem[];
  /** References already in the profile. */
  readonly contents: readonly string[];
  readonly profileLabel: string;
  readonly filter: LibraryFilter;
  readonly onFilter: (next: LibraryFilter) => void;
  readonly onAdd: (item: ProfileItem) => void;
}

function LibraryRows({
  items,
  contents,
  profileLabel,
  onAdd,
  onDragStart,
  onDragEnd,
  addedLabel,
}: Omit<LibraryProps, 'filter' | 'onFilter'> & {
  onDragStart?: (event: DragEvent<HTMLLIElement>, item: ProfileItem) => void;
  onDragEnd?: () => void;
  addedLabel: string;
}) {
  if (items.length === 0) return <li className="px-2 py-3 text-cell text-muted">No components match.</li>;
  return (
    <>
      {items.map(item => {
        const added = contents.includes(item.reference);
        return (
          <li
            key={item.reference}
            className={cn(ITEM_ROW, onDragStart !== undefined && !added && 'cursor-grab')}
            draggable={onDragStart !== undefined && !added}
            onDragStart={onDragStart === undefined ? undefined : event => onDragStart(event, item)}
            onDragEnd={onDragEnd}
            data-library-item={item.reference}
          >
            <ItemBody>
              <ItemLine>
                {onDragStart === undefined ? null : (
                  <GripVertical size={14} aria-hidden="true" className="shrink-0 text-muted" />
                )}
                <KindTag kind={item.kind} />
                <ItemName name={item.name} />
              </ItemLine>
              <ItemChips scope={item.scope} />
            </ItemBody>
            <Button
              className={ITEM_ACTIONS}
              type="button"
              size="sm"
              variant="ghost"
              disabled={added}
              aria-label={added ? `${item.name} is in ${profileLabel}` : `Add ${item.name} to ${profileLabel}`}
              data-library-add={item.reference}
              onClick={() => onAdd(item)}
            >
              {added ? addedLabel : 'Add'}
            </Button>
            {item.kind === 'mcp' ? (
              <McpStatusFooter name={item.name} usedByRuntimes={item.usedByRuntimes ?? 0} />
            ) : null}
          </li>
        );
      })}
    </>
  );
}

/**
 * Where an MCP server stands, under its library row: the panel MCP contributes to `runtimes.component-mcp`, handed the
 * component's name (the subject) and how many runtimes use it. Nothing is drawn where no panel is placed, or off a
 * machine page, so the row reads as it did before the slot.
 */
export function McpStatusFooter({ name, usedByRuntimes }: { readonly name: string; readonly usedByRuntimes: number }) {
  const daemon = currentDaemon();
  // Optional footer: placed AND its plugin usable on THIS daemon — with MCP off, the shell's "is off" line under every
  // row would be noise, so nothing is drawn (and the panel never mounts, so it never reads).
  const usable = useSlotHasUsablePanels(daemon ?? '', COMPONENT_MCP_SLOT);
  if (daemon === null || !usable) return null;
  return (
    <div className="col-span-2 min-w-0" data-library-mcp-status={name}>
      <PanelSlot daemon={daemon} slot={COMPONENT_MCP_SLOT} subject={name} props={{ usedByRuntimes }} />
    </div>
  );
}

/**
 * EVERY ROW HAS ONE SHAPE (library and contents, phone and desktop): a two-column grid — the item on
 * the left (its line, then any chips wrapping beneath), and a fixed action cluster on the right,
 * centred — so a long name or a chip never reflows one row differently from the next.
 */
export const ITEM_ROW =
  'fy-item-row grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-b border-border px-2 py-1.5 last:border-b-0';

/** The right-hand cluster, centred against the whole left column. */
export const ITEM_ACTIONS = 'fy-item-actions col-start-2 flex shrink-0 gap-0.5';

/** The left column: the line, then any chips beneath it. */
export function ItemBody({ children }: { children: ReactNode }) {
  return <span className="col-start-1 flex min-w-0 flex-col gap-1">{children}</span>;
}

export function ItemLine({ children }: { children: ReactNode }) {
  return <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">{children}</span>;
}

export function ItemName({ name }: { name: string }) {
  return <span className="min-w-[6rem] flex-1 break-words text-cell font-semibold text-fg">{name}</span>;
}

/** The scope chip and any override chips, beneath the line; nothing at all for a generic item with none. */
export function ItemChips({ scope, children }: { scope: ProfileItem['scope']; children?: ReactNode }) {
  const chips = [children].flat().filter(each => each !== null && each !== undefined && each !== false);
  if (scope === 'generic' && chips.length === 0) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      <ScopeTag scope={scope} />
      {children}
    </span>
  );
}

/** A scope chip, shown only for an item narrowed to one tool. */
function ScopeTag({ scope }: { scope: ProfileItem['scope'] }) {
  if (scope === 'generic') return null;
  const words = { 'claude-code': 'Claude only', codex: 'Codex only', mixed: 'Mixed' } as const;
  return (
    <span className="kt-badge shrink-0" data-tone={scope === 'mixed' ? 'warn' : 'accent'} data-item-scope={scope}>
      {Object.hasOwn(words, scope) ? words[scope as keyof typeof words] : scope}
    </span>
  );
}

/** The desktop library beside the contents: drag a row in, or drop a contents row here to remove it. */
export function LibraryPanel(
  props: LibraryProps & {
    readonly onDragStart: (event: DragEvent<HTMLLIElement>, item: ProfileItem) => void;
    readonly onDragEnd: () => void;
    /** A contents row is being dragged: this panel takes it as a removal. */
    readonly removing: boolean;
    readonly onRemoveDrop: () => void;
  },
) {
  const { items, filter, onFilter, removing, onRemoveDrop } = props;
  const shown = filterLibrary(items, filter.query, filter.kind, filter.kinds);
  return (
    <section
      aria-label="Component library"
      className={cn(
        'kt-panel fy-wide-only min-w-0 flex-col',
        removing && 'outline-dashed outline-2 outline-offset-[-2px] outline-[var(--err)]',
      )}
      data-profile-library=""
      onDragOver={event => {
        if (!removing) return;
        event.preventDefault();
      }}
      onDrop={event => {
        if (!removing) return;
        event.preventDefault();
        onRemoveDrop();
      }}
    >
      <div className="flex min-w-0 flex-col gap-2 border-b border-border px-panel py-2">
        <h4 className="kt-label m-0">Library</h4>
        <FilterBar filter={filter} onFilter={onFilter} />
      </div>
      <ul className="fy-wide-scroll m-0 flex min-w-0 list-none flex-col px-1 py-1">
        <LibraryRows {...props} items={shown} addedLabel="In profile" />
      </ul>
      <p className="m-0 px-panel pb-2 text-meta text-muted">
        Drag into the profile, or drag a profile item back here to remove it.
      </p>
    </section>
  );
}

/**
 * The phone's picker: the same library as a sheet, each row with Add. Portalled to the body, so the
 * sheet is laid out against the screen rather than inside the tab it was opened from.
 */
export function AddPicker(
  props: LibraryProps & {
    readonly open: boolean;
    readonly onClose: () => void;
    readonly refusal: string | null;
  },
) {
  const { open, onClose, items, filter, onFilter, refusal, profileLabel } = props;
  const heading = useId();
  const shown = filterLibrary(items, filter.query, filter.kind, filter.kinds);
  return createPortal(
    <BottomSheet
      id="profile-add-picker"
      open={open}
      onClose={onClose}
      labelledBy={heading}
      closeLabel="Close the picker"
      panelClassName="kt-details bg-surface"
      zIndexClass="z-50"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-panel pb-4" data-profile-picker="">
        <h2 id={heading} className="m-0 font-display text-title font-semibold text-fg">
          Add to {profileLabel}
        </h2>
        <FilterBar filter={filter} onFilter={onFilter} autoFocus />
        {refusal === null ? null : <CatalogNote tone="warn" role="alert" spot="picker-refused" title={refusal} />}
        <ul className="m-0 flex min-h-0 min-w-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-0">
          <LibraryRows {...props} items={shown} addedLabel="Added" />
        </ul>
        <Button type="button" variant="primary" className="min-h-[44px]" data-picker-done="" onClick={onClose}>
          Done
        </Button>
      </div>
    </BottomSheet>,
    document.body,
  );
}
