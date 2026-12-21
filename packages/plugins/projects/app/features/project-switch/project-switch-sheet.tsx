/**
 * THE SWITCH SHEET: pick another project from anywhere in a project's screens.
 *
 * Search on top, then Pinned, Recent and All (a search shows one list of results). Each row opens that project; its pin
 * (a borderless icon button with a 44px hit area) pins or unpins without leaving the sheet. One frame, two shapes: a bottom sheet on a phone and a centred dialog
 * everywhere else, both modal with Escape, focus-in and focus-back. Presentational: the projects, the pins and what to do
 * on a pick are handed in, so the unit tier mounts the shipped component.
 */
import { BottomSheet, useDialogFocus, useScrimDismiss } from '@ferretry/app/ui';
import { Check, Pin, PinOff, Search } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type SwitchRow, switchSections } from './switch-model.ts';

const TITLE = 'Switch project';
const CLOSE_LABEL = 'Close the project switcher';

export interface ProjectSwitchSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly presentation: 'sheet' | 'dialog';
  readonly projects: readonly ProjectInfo[];
  readonly pins: readonly string[];
  readonly opened?: Readonly<Record<string, number>>;
  readonly daemon: string;
  readonly currentId: string;
  readonly onPick: (projectId: string) => void;
  readonly onTogglePin: (key: string) => void;
}

function Row({
  row,
  onPick,
  onTogglePin,
}: {
  readonly row: SwitchRow;
  readonly onPick: (projectId: string) => void;
  readonly onTogglePin: (key: string) => void;
}) {
  return (
    <li className="flex min-w-0 items-stretch gap-xs" data-switch-row={row.project.name}>
      <button
        type="button"
        className="kt-menu-item min-h-[44px] min-w-0 flex-1 justify-between text-left"
        data-active={row.current ? 'true' : undefined}
        aria-current={row.current ? 'true' : undefined}
        title={row.project.path}
        onClick={() => onPick(row.project.id)}
      >
        <span className="min-w-0">
          <span className="block truncate text-ui font-medium text-fg">{row.project.name}</span>
          <span className="block truncate text-meta text-muted">{row.line}</span>
        </span>
        {row.current && <Check className="shrink-0 text-accent" size={16} aria-label="Open now" />}
      </button>
      <button
        type="button"
        className="kt-btn h-11 w-11 shrink-0 self-center p-0"
        data-variant="ghost"
        aria-pressed={row.pinned}
        aria-label={`${row.pinned ? 'Unpin' : 'Pin'} ${row.project.name}`}
        data-switch-pin={row.pinned ? 'on' : 'off'}
        onClick={() => onTogglePin(row.key)}
      >
        {row.pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
      </button>
    </li>
  );
}

function Body({ projects, pins, opened, daemon, currentId, onPick, onTogglePin }: ProjectSwitchSheetProps) {
  const [query, setQuery] = useState('');
  const sections = switchSections({ projects, pins, opened, daemon, currentId, query });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-sm px-panel pb-panel" data-switch-body="">
      <label className="relative block shrink-0">
        <span className="sr-only">Search projects</span>
        <Search
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          size={16}
          aria-hidden="true"
        />
        <input
          className="kt-input min-h-[44px] w-full"
          style={{ paddingInlineStart: '2.25rem' }}
          type="search"
          placeholder="Search projects"
          value={query}
          onChange={event => setQuery(event.target.value)}
          data-switch-search=""
        />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto" data-switch-list="">
        {sections.length === 0 ? (
          <p className="m-0 text-meta text-faint" role="status" data-switch-empty="">
            {query.trim() === '' ? 'No projects to switch to yet.' : `No project matches “${query.trim()}”.`}
          </p>
        ) : (
          sections.map(section => (
            <section key={section.id} className="grid gap-xs pb-sm" data-switch-section={section.id}>
              <h3 className="m-0 text-meta font-semibold uppercase tracking-wide text-muted">{section.title}</h3>
              <ul className="m-0 grid list-none gap-xs p-0">
                {section.rows.map(row => (
                  <Row key={row.key} row={row} onPick={onPick} onTogglePin={onTogglePin} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

function Heading({ id }: { readonly id: string }) {
  return (
    <h2 id={id} className="m-0 min-w-0 flex-1 truncate font-display text-title font-semibold tracking-display text-fg">
      {TITLE}
    </h2>
  );
}

function CloseButton({ onClose }: { readonly onClose: () => void }) {
  return (
    <button type="button" aria-label={CLOSE_LABEL} className="kt-btn h-11 w-11 shrink-0 p-0" onClick={onClose}>
      ×
    </button>
  );
}

function SwitchDialog(props: ProjectSwitchSheetProps) {
  const { open, onClose } = props;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const { onKeyDown } = useDialogFocus(open, dialogRef, onClose);
  const scrim = useScrimDismiss(onClose);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-2"
      data-project-switch="dialog"
      role="presentation"
    >
      <button
        type="button"
        aria-label={CLOSE_LABEL}
        className="absolute inset-0 cursor-default"
        {...scrim}
        tabIndex={-1}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="kt-panel relative flex max-h-[min(86dvh,640px)] w-full max-w-md flex-col overflow-hidden p-0 shadow-popover focus:outline-none"
      >
        <header className="flex min-w-0 shrink-0 items-center gap-sm border-b border-border-soft px-panel py-3">
          <Heading id={titleId} />
          <CloseButton onClose={onClose} />
        </header>
        <div className="flex min-h-0 flex-1 flex-col pt-panel">
          <Body {...props} />
        </div>
      </div>
    </div>
  );
}

function SwitchBottomSheet(props: ProjectSwitchSheetProps) {
  const { open, onClose } = props;
  const titleId = useId();
  return (
    <BottomSheet
      id="project-switch"
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      closeLabel={CLOSE_LABEL}
      panelClassName="kt-details bg-surface"
      maxHeight="min(90dvh, calc(var(--app-h, 100dvh) - var(--gap-xs)))"
      zIndexClass="z-50"
    >
      <header className="flex min-w-0 shrink-0 items-center gap-sm px-panel pb-row-y" data-project-switch="sheet">
        <Heading id={titleId} />
        <CloseButton onClose={onClose} />
      </header>
      {open ? <Body {...props} /> : null}
    </BottomSheet>
  );
}

export function ProjectSwitchSheet(props: ProjectSwitchSheetProps) {
  return props.presentation === 'sheet' ? <SwitchBottomSheet {...props} /> : <SwitchDialog {...props} />;
}
