/**
 * ONE FERRET IN THE LIST: the status mark, its task as the title and the directory it runs in. The callsign is not
 * drawn (a title names the work); it stays in the row's tooltip, in Info and in `:agent` references. The whole row is ONE link to the ferret's chat; the open one is a soft filled pill.
 *
 * THE TITLE IS ALWAYS THE TASK NAME (typed at start, else made from the first message, else a rename), else the folder.
 *
 * A ferret with sub-ferrets draws a chevron with their count (`branch`): the sub-ferrets are the row's `children`, drawn
 * only while it is open. A pin button (`onPin`) pins or unpins in one press; the same act is in the row menu.
 *
 * The row menu belongs to whoever provides `RowMenuContext`. Without one the row draws no ⋯ and leaves the browser's own
 * right-click alone.
 */

import { PanelSlot, useScreenHref } from '@ferretry/app';
import { ChevronDown, ChevronRight, CircleHelp, Pin } from 'lucide-react';
import { type ReactNode, useContext, useLayoutEffect, useRef, useState, memo } from 'react';
import { flushSync } from 'react-dom';
import {
  FERRET_LIST_ROW_MARK_SLOT,
  type FerretListRowMarkSlotProps,
  type FerretNeedsYou,
  type ListedFerret,
  modeOf,
} from '../../../contract/index.ts';
import { ferretTitles } from '../../lib/ferret-title.ts';
import { StatusMark } from '../../lib/status-mark.tsx';
import { RouteLink } from '../../ui.ts';
import { ferretChatHref } from '../new-ferret/hrefs.ts';
import { OutdatedMark } from '../restart-outdated/outdated-mark.tsx';
import {
  ferretDirectory,
  folderSuffix,
  isPinned,
  isStopped,
  linkLine,
  QUOTA_CHIP_FROM_PERCENT,
  rowTags,
} from './list-model.ts';
import { useRowContextGesture } from './row-context-gesture.ts';
import { useDirCut } from './use-dir-cut.ts';
import { RowMenuContext, type RowMenuTrigger } from './row-menu-context.ts';

export interface FerretRowProps {
  readonly ferret: ListedFerret;
  readonly daemon: string;
  readonly active: boolean;
  /** The folder of the group this row sits under: the row names its own folder only when it differs (`folderSuffix`). */
  readonly groupPath?: string;
  /** The tag the list is held to: the row draws it first. */
  readonly onlyTag?: string | null;
  /** The title of the ferret that started this one, whether the row is nested under it or not: the row says whose helper it is, in words. */
  readonly helperOf?: string;
  /** Open items waiting on the owner (`ferrets.needs-you`): a bold name, a count and the ask. Absent: none. */
  readonly needsYou?: FerretNeedsYou;
  /** The ferret just asked a question that has no line yet: it waits for the owner. */
  readonly asking?: true;
  readonly onNavigate?: (to: string) => void;
  /** The daemon's client, which keys what "Restart outdated" last answered (`restart-outdated/restart-overlay.ts`). */
  readonly overlayKey?: object;
  /** Pins (`true`) or unpins the ferret. Absent: the row draws no pin button. */
  readonly onPin?: (pinned: boolean) => void;
  /** The sub-ferrets under this one: how many, whether they are drawn now, and how the reader flips it. */
  readonly branch?: { readonly count: number; readonly open: boolean; readonly toggle: () => void };
  /** The rows of the sub-ferrets, drawn under this one while `branch.open`. */
  readonly children?: ReactNode;
}

/** What the number's own link says aloud: "3 open items, open the first" (the first in the order the next item follows by itself). */
const firstWords = (count: number): string => `${count} open ${count === 1 ? 'item' : 'items'}, open the first`;

/**
 * Where the number stands in the row's line (the middle of its box, against the line), measured after every draw and whenever the line changes
 * size, so its own link can lie over it. The number is drawn INSIDE the row's link and a link must not stand inside a link: the press target is
 * a sibling over it, as the pin and the menu are.
 */
function useNumberSpot(
  number: { readonly current: HTMLElement | null },
  line: { readonly current: HTMLElement | null },
  on: boolean,
): { readonly x: number; readonly y: number; readonly half: number } | null {
  const [spot, setSpot] = useState<{ readonly x: number; readonly y: number; readonly half: number } | null>(null);
  useLayoutEffect(() => {
    const at = number.current;
    const box = line.current;
    if (!on || at === null || box === null) {
      setSpot(null);
      return undefined;
    }
    const measure = (): void => {
      const mine = at.getBoundingClientRect();
      const whole = box.getBoundingClientRect();
      const next = {
        x: Math.round(mine.left - whole.left + mine.width / 2),
        y: Math.round(mine.top - whole.top + mine.height / 2),
        half: Math.round(mine.width / 2),
      };
      setSpot(before =>
        before !== null && before.x === next.x && before.y === next.y && before.half === next.half ? before : next,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    watch.observe(at);
    return () => watch.disconnect();
  });
  return spot;
}

/** What a count badge says aloud: "3 open Inbox items". */
const waitingWords = (count: number): string => `${count} open Inbox ${count === 1 ? 'item' : 'items'}`;

function FerretRowView({
  ferret,
  daemon,
  active,
  groupPath,
  onlyTag = null,
  helperOf,
  needsYou,
  asking,
  onNavigate,
  overlayKey,
  onPin,
  branch,
  children,
}: FerretRowProps): ReactNode {
  const { title, ferret: callsign } = ferretTitles(ferret);
  const helper =
    helperOf === undefined ? undefined : `${modeOf(ferret) === 'auto' ? 'auto helper' : 'helper'} of ${helperOf}`;
  const openMenu = useContext(RowMenuContext);
  const link = useRef<HTMLAnchorElement | null>(null);
  const [pressing, setPressing] = useState(false);
  const titleLine = useRef<HTMLSpanElement | null>(null);
  const lineBox = useRef<HTMLDivElement | null>(null);
  const numberBox = useRef<HTMLSpanElement | null>(null);
  const screenHref = useScreenHref();
  const first = needsYou?.first;
  // The number is its own link only where the agenda says where a press goes AND the page can step its router.
  const numberSpot = useNumberSpot(numberBox, lineBox, first !== undefined && onNavigate !== undefined);
  /**
   * A PRESS ON THE ROW, or on its number: the first item that waits, over the chat of THIS ferret, so closing the item leaves you there. Asked NOW: the
   * number may be seconds old. Nothing left (or only put off) = the chat, never an empty window.
   */
  const open =
    onNavigate === undefined
      ? undefined
      : (): void => {
          const chat = ferretChatHref(daemon, ferret.id);
          const where = first?.();
          const item = where === undefined ? undefined : screenHref(daemon, where.plugin, where.screen, where.params);
          // The chat is drawn before the item comes: what an item stands over is the last page that was drawn, and two steps in one draw left out the chat.
          if (item === undefined) onNavigate(chat);
          else if (!active) flushSync(() => onNavigate(chat));
          if (item !== undefined) onNavigate(item);
        };
  const ask = (x: number, y: number, trigger: RowMenuTrigger): void =>
    openMenu?.({
      ferret,
      x,
      y,
      trigger,
      focusRow: () => {
        const node = link.current;
        if (node === null || !node.isConnected) return false;
        node.focus();
        return true;
      },
    });
  // Right-click, the Menu key, Shift+F10 and a held finger all open the same menu; `undefined` (no provider) leaves the
  // browser's own context menu and every key alone.
  const gesture = useRowContextGesture<ListedFerret>(
    openMenu === undefined ? undefined : (_ferret, x, y, by) => ask(x, y, by),
    ferret,
    setPressing,
  );
  const pinned = isPinned(ferret);
  const suffix = folderSuffix(ferret, groupPath);
  useDirCut(titleLine, suffix !== null);
  const unreachable = linkLine(ferret, Date.now());
  const tags = rowTags(ferret.tags ?? [], onlyTag);
  return (
    <li className="fy-sbar__row" data-sbar-row={ferret.id}>
      <div className="fy-sbar__line" ref={lineBox}>
        <RouteLink
          aria-current={active ? 'page' : undefined}
          aria-haspopup={openMenu === undefined ? undefined : 'menu'}
          className="fy-sbar__session"
          data-sbar-branch={branch === undefined ? undefined : ''}
          data-sbar-needs-you={needsYou === undefined ? undefined : ''}
          data-sbar-pinned={isPinned(ferret) ? '' : undefined}
          data-sbar-pressing={pressing ? '' : undefined}
          data-sbar-session={ferret.id}
          data-sbar-stopped={isStopped(ferret) ? '' : undefined}
          {...gesture}
          ref={link}
          title={`${title}${callsign === null ? '' : ` — ${callsign}`}\n${ferret.folder ?? ferretDirectory(ferret)}${ferret.tags === undefined ? '' : `\nTags: ${ferret.tags.join(', ')}`}${needsYou === undefined || needsYou.ask === '' ? '' : `\nWaiting on you: ${needsYou.ask}`}`}
          to={ferretChatHref(daemon, ferret.id)}
          {...(open === undefined ? {} : { onNavigate: open })}
        >
          <StatusMark ferret={ferret} />
          <span className="fy-sbar__title" ref={titleLine}>
            {/* The head: the title and the question (the count is NOT part of it: it stands outside the title, see below). One non-wrapping unit, so they stay on the line together and the
                TITLE gives way first (it ellipsizes); everything after it wraps out of the one clipped line when it does not fit. */}
            <span className="fy-sbar__head">
              {/* The CORE (the title and the question) never splits. The count is NOT part of this head: it stands outside the title, a sibling of it
                  in the row's link, so the hover's fade of the title can never reach it. */}
              <span className="fy-sbar__core">
                {/* The one-line list hides the line that says it, and a helper at the top would read as a ferret of its own: the arrow of the chat's
                    own bar stands before its name there (`ferret-list.css`). */}
                {helper === undefined ? null : (
                  <span className="fy-sbar__helper-sign" data-sbar-helper-sign="" title={helper}>
                    <span aria-hidden="true">↑</span>
                    <span className="sr-only">{helper}, </span>
                  </span>
                )}
                <span className="fy-sbar__name">{title}</span>
                {/* The question it waits on is an icon here, never a second line: the words are on hover (and in the row's own
                    tooltip), the open item itself is in the Inbox. */}
                {asking === undefined || (needsYou !== undefined && needsYou.ask !== '') ? null : (
                  <span
                    aria-label="Waits for you"
                    className="fy-sbar__ask-mark"
                    data-sbar-asking=""
                    role="img"
                    title="Waits for you"
                  >
                    <CircleHelp aria-hidden="true" size={14} />
                  </span>
                )}
                {needsYou === undefined || needsYou.ask === '' ? null : (
                  <span
                    aria-label={`Waiting on you: ${needsYou.ask}`}
                    className="fy-sbar__ask-mark"
                    data-sbar-ask=""
                    role="img"
                    title={needsYou.ask}
                  >
                    <CircleHelp aria-hidden="true" size={14} />
                  </span>
                )}
              </span>
            </span>
            <OutdatedMark ferret={ferret} overlayKey={overlayKey} />
            {tags.shown.length === 0 ? null : (
              <span className="fy-sbar__tags">
                {tags.shown.map(tag => (
                  <span className="fy-sbar__tag" data-sbar-tag={tag} key={tag}>
                    {tag}
                  </span>
                ))}
                {tags.more === 0 ? null : (
                  <span
                    aria-label={`and ${tags.more} more`}
                    className="fy-sbar__more-tags"
                    data-sbar-more-tags=""
                    role="img"
                  >
                    +{tags.more}
                  </span>
                )}
              </span>
            )}
            {/* Marks other plugins own are drawn through the slot Ferrets offers. Usage draws the quota only from
                `minPercent` (a tiny chip when a window runs high); below it the number lives in the info pane. */}
            {ferret.runtime === undefined ? null : (
              <span className="fy-sbar__marks" data-sbar-marks="">
                <PanelSlot
                  daemon={daemon}
                  props={
                    {
                      ferret: ferret.id,
                      runtime: ferret.runtime,
                      minPercent: QUOTA_CHIP_FROM_PERCENT,
                      ...(ferret.login === undefined ? {} : { login: ferret.login }),
                    } satisfies FerretListRowMarkSlotProps
                  }
                  slot={FERRET_LIST_ROW_MARK_SLOT}
                  subject={ferret.id}
                />
              </span>
            )}
            {/* Truncated from the left (`direction: rtl`), so the folder's own name survives; `bdi` keeps the path's
                slashes reading left to right inside it. Drawn only when it is not the group's own folder. */}
            {suffix === null ? null : (
              <span className="fy-sbar__dir" data-sbar-dir="" title={ferret.folder}>
                <bdi>{suffix}</bdi>
              </span>
            )}
          </span>
          {/* The number is a child of the LINK, not of the title: the title's end fades under the hover (a mask hides everything inside it, an absolutely
              placed child included), and the number must never fade. */}
          {needsYou === undefined ? null : (
            <span
              aria-label={waitingWords(needsYou.count)}
              className="fy-sbar__unread"
              data-sbar-digits={Math.min(String(needsYou.count).length, 3)}
              data-sbar-unread=""
              ref={numberBox}
              role="img"
            >
              {needsYou.count}
            </span>
          )}
          {helper === undefined ? null : (
            <span className="fy-sbar__detail" data-sbar-detail="">
              <span className="fy-sbar__sub" data-sbar-helper-of="">
                {helper}
              </span>
            </span>
          )}
          {/* A machine that cannot be reached, and a helper's "helper of <starter>", are the two things a row says on a second line: the first is rare and is why the row's
              ferret does nothing. */}
          {unreachable === undefined ? null : (
            <span className="fy-sbar__detail" data-sbar-detail="">
              <span className="fy-sbar__sub" data-sbar-link-line="">
                {unreachable}
              </span>
            </span>
          )}
        </RouteLink>
        {first === undefined || open === undefined || needsYou === undefined || numberSpot === null ? null : (
          <a
            className="fy-sbar__number-link"
            // A right press, the Menu key and a held finger on the number are the row's own: its menu, not the browser's.
            {...gesture}
            data-sbar-number-link=""
            href={ferretChatHref(daemon, ferret.id)}
            onClick={event => {
              // Ctrl, Cmd, Shift, Alt: what a browser does with the row's own link (the chat). The middle button never clicks.
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              event.preventDefault();
              open();
            }}
            style={{ left: numberSpot.x, top: numberSpot.y, ['--nb-half' as string]: `${numberSpot.half}px` }}
          >
            <span className="sr-only">{firstWords(needsYou.count)}</span>
          </a>
        )}
        {branch === undefined ? null : (
          <button
            aria-expanded={branch.open}
            aria-label={`${branch.open ? 'Hide' : 'Show'} ${branch.count} sub-${branch.count === 1 ? 'ferret' : 'ferrets'} of ${title}`}
            className="fy-sbar__branch"
            data-sbar-branch-toggle=""
            data-sbar-digits={branch.count > 99 ? 3 : String(branch.count).length}
            onClick={branch.toggle}
            type="button"
          >
            {branch.open ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
            <span>{branch.count > 99 ? '99+' : branch.count}</span>
          </button>
        )}
        {onPin === undefined ? null : (
          <button
            aria-label={`${pinned ? 'Unpin' : 'Pin'} ${title}`}
            aria-pressed={pinned}
            className="fy-sbar__pin"
            data-sbar-pin=""
            onClick={() => onPin(!pinned)}
            type="button"
          >
            <Pin aria-hidden="true" size={14} />
          </button>
        )}
        {openMenu === undefined ? null : (
          <button
            aria-haspopup="menu"
            aria-label={`Actions for ${title}`}
            className="fy-sbar__more"
            data-sbar-more=""
            onClick={event => {
              const box = event.currentTarget.getBoundingClientRect();
              ask(box.left, box.bottom, 'mouse');
            }}
            type="button"
          >
            ⋯
          </button>
        )}
      </div>
      {branch?.open === true && children !== undefined ? <ul className="fy-sbar__children">{children}</ul> : null}
    </li>
  );
}

/**
 * Whether a row would draw what it drew: the ferret (the SAME object while its values are the same: `stableRows`), where it
 * stands, what waits on the owner, and the branch. The functions it is handed are made anew on every render of the list and
 * do the same thing each time, so only whether there is one is compared. A parent row (it holds its sub-ferrets' rows as
 * children) always draws again: its children are made anew too.
 */
export function sameRow(before: FerretRowProps, after: FerretRowProps): boolean {
  return (
    before.children === undefined &&
    after.children === undefined &&
    before.ferret === after.ferret &&
    before.daemon === after.daemon &&
    before.active === after.active &&
    before.groupPath === after.groupPath &&
    before.onlyTag === after.onlyTag &&
    before.helperOf === after.helperOf &&
    before.needsYou === after.needsYou &&
    before.asking === after.asking &&
    before.overlayKey === after.overlayKey &&
    (before.onPin === undefined) === (after.onPin === undefined) &&
    (before.onNavigate === undefined) === (after.onNavigate === undefined) &&
    before.branch?.count === after.branch?.count &&
    before.branch?.open === after.branch?.open
  );
}

export const FerretRow = memo(FerretRowView, sameRow);
