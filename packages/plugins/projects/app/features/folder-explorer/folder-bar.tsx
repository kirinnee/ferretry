/**
 * THE FOLDER BAR: the open folder as ONE slim bar. By default it is [Up] and the breadcrumbs, each a press; a small pencil at
 * its end (or a press on the free part) turns THE SAME bar into a text field holding the whole path, selected. The bar keeps
 * its height and width, so nothing grows or jumps. Enter goes, Escape (or leaving the field unchanged) goes back to the crumbs.
 * There is no Go button and no second path line; a phone's own "go" key sends it (`enterKeyHint`).
 *
 * The bar only ASKS. The daemon decides whether a path may be opened (the fence stays there), so a refusal comes back as the
 * daemon's own sentence under the bar while the typed text and the old listing stay where they are.
 *
 * A long path stays on ONE line with no measuring: past `FOLD_AFTER` crumbs the FRONT folds into "…", which opens them as a
 * menu (the last two always stand); the last folder never shrinks before the ones in front of it. The tick that replaces the
 * pencil while typing sends the path; a refused path keeps its text until Escape, also when the field is left.
 */
import { ArrowUp, Check, ChevronRight, Ellipsis, Pencil, X } from 'lucide-react';
import { type MouseEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuAnchor, cn } from '@ferretry/app/ui';
import { normaliseTyped, spellPath } from './explorer-model.ts';

/** More crumbs than this fold their FRONT into a "…" menu; the last two always stand. */
const FOLD_AFTER = 4;

export interface BarCrumb {
  readonly name: string;
  readonly path: string;
}

/** What the bar draws for a crumb list: the crumbs that show, and the ones folded into "…" (in path order). */
export const foldCrumbs = (
  crumbs: readonly BarCrumb[],
  /** Too little room for the one before the last: only the last one stands, everything above it is in the menu. */
  compact = false,
): { readonly folded: readonly BarCrumb[]; readonly tail: readonly BarCrumb[] } =>
  compact && crumbs.length > 1
    ? { folded: crumbs.slice(0, -1), tail: crumbs.slice(-1) }
    : crumbs.length > FOLD_AFTER
      ? { folded: crumbs.slice(0, -2), tail: crumbs.slice(-2) }
      : { folded: [], tail: crumbs };

/** A name narrower than this (a sliver of a letter between two arrows) is not drawn: it goes into the menu. */
const MIN_NAME_PX = 48;
const CHEVRON_PX = 14;
const FOLD_BUTTON_PX = 30;

export interface FolderBarProps {
  readonly crumbs: readonly BarCrumb[];
  /** The open folder, spelled the way the field shows it (`~`, `~/work`). */
  readonly current: string;
  /** The daemon's sentence when the last typed path was refused, else `null`. */
  readonly refusal: string | null;
  /** The folder above, or `null` at the home folder (no Up is drawn). */
  readonly up: string | null;
  readonly onOpen: (path: string) => void;
  /** A folder is being read right now: words typed meanwhile belong to the folder that arrives. */
  readonly reading?: boolean;
  /** Opens a typed path the way a choosing press does and answers how it went: the bar closes its field only on `went`. */
  readonly onGo: (typed: string) => Promise<'went' | 'refused' | 'stale'>;
  /** Escape: the field goes back to `current`, and a refusal is cleared by the caller. */
  readonly onRestore: () => void;
  /** The path typed and not yet opened (changed words), or `null`: the folder that is open is what a press on a choosing button takes. */
  readonly onTypedChange: (typed: string | null) => void;
}

export const BAR_HEIGHT = 'h-[max(36px,var(--target-floor,0px))]';
const INNER_BUTTON =
  'inline-flex h-full shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus aspect-square';

export function FolderBar({
  crumbs,
  current,
  refusal,
  up,
  reading = false,
  onOpen,
  onGo,
  onRestore,
  onTypedChange,
}: FolderBarProps) {
  const errorId = useId();
  const field = useRef<HTMLInputElement>(null);
  const foldRef = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const typingRef = useRef(false);
  const [typing, setTyping] = useState(false);
  const [fold, setFold] = useState<MenuAnchor | null>(null);
  // An edit belongs to the folder it was typed in: the moment another folder is open the edit is dropped and the crumbs return.
  const [seen, setSeen] = useState(current);
  const [edit, setEdit] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const prevNatural = useRef(0);
  const [compact, setCompact] = useState(false);
  // Typing that began while a folder was still being read keeps its changed words when that folder arrives.
  const typedWhileReading = useRef(false);
  if (seen !== current) {
    setSeen(current);
    const keep = typing && typedWhileReading.current && edit !== null && normaliseTyped(edit) !== normaliseTyped(seen);
    // The first arrival ends it: a folder the person goes on to by hand drops the words again.
    typedWhileReading.current = false;
    if (!keep) {
      setEdit(null);
      setTyping(false);
    }
    setCompact(false);
  }
  const text = edit ?? current;
  typingRef.current = typing;
  const readingRef = useRef(false);
  readingRef.current = reading;
  const { folded, tail } = foldCrumbs(crumbs, compact);
  // The whole path is readable without typing: a title on the bar and on every crumb says the path up to it, the way the field spells it.
  const shown = (path: string): string => spellPath(crumbs, path);

  // Changed words are the path that Use this folder, Next and Start open first; unchanged words are nothing.
  const changed = normaliseTyped(text) !== normaliseTyped(current) && normaliseTyped(text) !== '';
  const pending = typing && changed ? normaliseTyped(text) : null;
  useEffect(() => onTypedChange(pending), [pending, onTypedChange]);

  useEffect(() => {
    if (!typing) return;
    field.current?.focus();
    field.current?.select();
  }, [typing]);

  // Ctrl+L / Cmd+L while the page has the focus: the browser's own "address bar" key types the path here instead.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'l' || !(event.ctrlKey || event.metaKey)) return;
      if (event.altKey || event.shiftKey) return;
      const mine = root.current;
      if (mine === null) return;
      // Not while another window lies over the explorer (New folder): only a dialog that holds this bar may keep the key.
      const over = [...document.querySelectorAll('[aria-modal="true"]')].some(modal => !modal.contains(mine));
      if (over) return;
      // With two explorers drawn, the one that has the focus; or the only one.
      const bars = document.querySelectorAll('[data-explorer-bar]').length;
      if (bars > 1 && !mine.contains(document.activeElement)) return;
      event.preventDefault();
      // Already typing: the key changes nothing (the words and the selection stay as they are).
      if (typingRef.current) return;
      typedWhileReading.current = readingRef.current;
      setEdit(current);
      setTyping(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [current]);

  // Room for the one before the last: under MIN_NAME_PX it is a sliver between two arrows, so it goes into the menu too.
  const measure = useCallback((): void => {
    const nav = navRef.current;
    if (nav === null || nav.clientWidth === 0) return;
    const last = nav.querySelector<HTMLElement>('[aria-current="page"]');
    const before = [...nav.querySelectorAll<HTMLElement>('button[data-explorer-crumb]')].at(-1);
    if (last === null) return;
    if (before !== undefined) prevNatural.current = before.scrollWidth;
    const lastWidth = Math.min(last.scrollWidth, nav.clientWidth);
    const room = nav.clientWidth - lastWidth - 2 * CHEVRON_PX - FOLD_BUTTON_PX;
    if (crumbs.length < 2) return;
    setCompact(was => {
      const squeezed = room < MIN_NAME_PX && room < prevNatural.current;
      if (!was) return squeezed;
      return !(room >= Math.max(MIN_NAME_PX, prevNatural.current) + 8);
    });
  }, [crumbs.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: compact and current change what is drawn, so the room is measured again
  useLayoutEffect(() => {
    if (typing) return;
    measure();
    const nav = navRef.current;
    if (nav === null || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(nav);
    return () => watch.disconnect();
  }, [typing, measure, compact, current]);

  const stopTyping = (): void => {
    setEdit(null);
    setTyping(false);
  };
  const submit = (): void => {
    const typed = normaliseTyped(text);
    if (typed === '') {
      stopTyping();
      onRestore();
    } else if (typed !== normaliseTyped(current) || refusal !== null) {
      // Answered well = the field closes, whatever the path is (a link to the open folder included). Refused: it stays.
      void onGo(typed).then(outcome => {
        if (outcome === 'went') stopTyping();
      });
    } else stopTyping();
  };
  const startTyping = (): void => {
    typedWhileReading.current = reading;
    setEdit(current);
    setTyping(true);
  };
  const crumb = (item: BarCrumb, last: boolean, first: boolean) => (
    <li
      key={item.path}
      className={cn('flex items-center gap-0.5', last ? 'max-w-full shrink-0' : 'min-w-0 shrink overflow-hidden')}
    >
      {!first && <ChevronRight className="shrink-0 text-faint" size={12} aria-hidden="true" />}
      {last ? (
        // Where you stand: plain text, no button to itself.
        <span
          className="min-w-0 max-w-full truncate px-1.5 text-ui font-semibold text-fg"
          aria-current="page"
          data-explorer-crumb={item.path}
          title={shown(item.path)}
        >
          {item.name}
        </span>
      ) : (
        <button
          type="button"
          className="h-[calc(100%-4px)] min-h-0 min-w-0 max-w-full truncate rounded-control px-1.5 text-ui text-muted hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-focus"
          data-explorer-crumb={item.path}
          title={shown(item.path)}
          onClick={() => onOpen(item.path)}
        >
          {item.name}
        </button>
      )}
    </li>
  );

  return (
    <div ref={root} className="grid gap-1" data-explorer-path-box="" data-explorer-bar="">
      <div
        className={cn(
          'flex w-full min-w-0 items-center gap-0.5 rounded-control border border-border bg-surface-2 p-0.5',
          BAR_HEIGHT,
          typing && 'ring-2 ring-focus',
        )}
        data-explorer-bar-mode={typing ? 'text' : 'crumbs'}
      >
        {up !== null && (
          <button
            type="button"
            className={INNER_BUTTON}
            aria-label="Up one folder"
            title="Up one folder"
            data-explorer-up={up}
            onClick={() => onOpen(up)}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </button>
        )}
        {typing ? (
          <input
            ref={field}
            type="text"
            className="mono h-full min-w-0 flex-1 px-1.5 text-ui text-fg"
            // Only the BOX wears the focus ring: the field itself draws no frame of its own, whatever the theme gives an input.
            style={{ outline: 'none', boxShadow: 'none', border: 0, background: 'transparent' }}
            aria-label="Folder path"
            aria-invalid={refusal === null ? undefined : true}
            aria-describedby={refusal === null ? undefined : errorId}
            value={text}
            enterKeyHint="go"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={event => setEdit(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              } else if (event.key === 'Escape') {
                // Escape inside a dialog closes it; here it only goes back to the crumbs.
                event.preventDefault();
                event.stopPropagation();
                stopTyping();
                onRestore();
              }
            }}
            // Leaving the field goes back to the old path, except after a refusal: that typing stays until Escape.
            // Unchanged words go back to the crumbs when the field is left. Changed words STAY (nothing opens by itself): the
            // press on Use this folder / Next opens them first. Leaving the WINDOW blurs the field while it is still active: keep all.
            onBlur={() => {
              if (!changed && refusal === null && document.activeElement !== field.current) stopTyping();
            }}
          />
        ) : (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the pencil beside the bar (and Ctrl+L) is the keyboard way to the same state
          <nav
            ref={navRef}
            aria-label="Folder path"
            className="flex h-full min-w-0 flex-1 cursor-text items-center"
            title={current}
            onClick={(event: MouseEvent<HTMLElement>) => {
              if ((event.target as HTMLElement).closest('button') === null) startTyping();
            }}
          >
            <ol className="m-0 flex h-full min-w-0 list-none items-center gap-0.5 overflow-hidden p-0">
              {folded.length > 0 && (
                <li className="flex shrink-0 items-center gap-0.5">
                  <button
                    ref={foldRef}
                    type="button"
                    className={cn(INNER_BUTTON, 'aspect-auto px-1.5')}
                    aria-label={`${folded.length} ${folded.length === 1 ? 'folder' : 'folders'} above`}
                    aria-haspopup="menu"
                    aria-expanded={fold !== null}
                    title="Folders above"
                    data-explorer-fold=""
                    onClick={() => {
                      const box = foldRef.current?.getBoundingClientRect();
                      setFold({
                        x: box?.left ?? 0,
                        y: box?.bottom ?? 0,
                        ...(box === undefined ? {} : { end: box.right }),
                      });
                    }}
                  >
                    <Ellipsis size={14} aria-hidden="true" />
                  </button>
                </li>
              )}
              {tail.map((item, index) => crumb(item, index === tail.length - 1, folded.length === 0 && index === 0))}
            </ol>
          </nav>
        )}
        {typing && (changed || refusal !== null) && (
          <button
            type="button"
            className={INNER_BUTTON}
            aria-label={`Back to ${current}`}
            title={`Back to ${current}`}
            data-explorer-bar-back=""
            // A phone has no Escape key: this does what Escape does, and must not blur the field first.
            onMouseDown={event => event.preventDefault()}
            onClick={() => {
              stopTyping();
              onRestore();
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className={cn(INNER_BUTTON, typing && 'text-accent')}
          aria-label={typing ? 'Go to this path' : 'Type a path'}
          title={typing ? 'Go to this path' : 'Type a path'}
          data-explorer-bar-switch=""
          // A press on the tick must not first blur the field (which would drop the typing): the press itself sends it.
          onMouseDown={event => event.preventDefault()}
          onClick={() => (typing ? submit() : startTyping())}
        >
          {typing ? <Check size={14} aria-hidden="true" /> : <Pencil size={14} aria-hidden="true" />}
        </button>
      </div>
      {refusal !== null && (
        <p id={errorId} className="m-0 text-meta text-err" role="alert" data-explorer-path-error="">
          {refusal.charAt(0).toUpperCase() + refusal.slice(1)}
        </p>
      )}
      <ContextMenu
        open={fold !== null}
        anchor={fold ?? { x: 0, y: 0 }}
        ariaLabel="Folders above"
        triggerRef={foldRef}
        items={folded.map(item => ({
          key: item.path,
          label: item.name,
          // A long name is cut in the label, so the path wraps in full under it (readable at 390).
          hint: shown(item.path),
          onSelect: () => onOpen(item.path),
        }))}
        onClose={() => setFold(null)}
      />
    </div>
  );
}
