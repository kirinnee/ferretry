/**
 * A COMPUTER'S FIRST PAGE (`/d/<daemon>`). Three questions, in this order: what needs me, what is running, do I have enough left;
 * then today, and one quiet line. The PAGE owns the places and their order; a plugin owns its facts and puts them in a place
 * (`HOME_SLOTS`). A plugin that is off leaves its place empty and the page closes over it.
 *
 * `daemon.status` stays the place for whatever else a plugin wants to say here (and for first-run setup, which holds the page).
 */
import { CircleCheck, Plus, Unplug } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button } from '../ui/primitives.tsx';
import { PanelSlot } from '../shell/views.tsx';
import { useRuntimeVersion, useShell } from '../shell/context.tsx';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';
import { HomeCard, NeedLine } from './home-parts.tsx';
import { HOME_SLOTS } from './home-slots.ts';
import { useExpectedNeeds } from './needs-expected.ts';
import { NeedsBoard, useNeedsFold, useNeedsTotal } from './needs-board.tsx';

/** How long a computer may stay silent before the page says so: a slow link answers well inside it. */
export const SILENT_MS = 6_000;

/** The computer has not answered for {@link SILENT_MS}. What was drawn before stays below it. */
function useSilent(daemon: string): boolean {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const online = runtime.online(daemon);
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    if (online) {
      setSilent(false);
      return undefined;
    }
    const timer = setTimeout(() => setSilent(true), SILENT_MS);
    return () => clearTimeout(timer);
  }, [online]);
  return silent && !online;
}

function NotAnswering() {
  const { runtime } = useShell();
  return (
    <div className="fy-home-card" role="status">
      {/* Its own board: this line is not one of "Needs you" and takes no place there. */}
      <NeedsBoard>
        <NeedLine
          icon={<Unplug size={17} />}
          title="No answer"
          tone="err"
          why="This computer may be asleep or offline."
        >
          <Button data-need-acts="" onClick={() => runtime.retryReads()}>
            Try again
          </Button>
        </NeedLine>
      </NeedsBoard>
    </div>
  );
}

function Area({
  area,
  wide = false,
  air,
  children,
}: {
  readonly area: string;
  /** Takes the whole row of the head's grid (the line over the columns). */
  readonly wide?: boolean;
  /** Extra room (px) above ('top') or under ('bottom') the line, on top of the head's own 2 px between rows. */
  readonly air?: { readonly side: 'top' | 'bottom'; readonly px: number };
  readonly children: ReactNode;
}) {
  return (
    <div
      className="fy-home__area"
      data-area={area}
      style={
        wide
          ? {
              gridColumn: '1 / -1',
              ...(air === undefined ? {} : { [air.side === 'top' ? 'marginTop' : 'marginBottom']: air.px }),
            }
          : undefined
      }
    >
      {children}
    </div>
  );
}

/**
 * Nothing waits: one calm line in the head, and no card at all. With something waiting the card says it, and this says nothing,
 * except for a ferret that JUST asked something: its line is not told yet (its first minute), so the card cannot hold it, and
 * this says so even while the card shows other notices.
 */
function Standing() {
  const { count, reading, held, failed } = useNeedsTotal();
  // A ferret that just asked something has no line for its first minute: say so, never "nothing" (and not "checking" either).
  if (held) return <p className="fy-home__say">A ferret just asked something</p>;
  if (count > 0 || failed.length > 0) return null;
  return reading ? (
    <p className="fy-home__say">Checking what needs you…</p>
  ) : (
    <p className="fy-home__say">
      <CircleCheck aria-hidden="true" size={17} />
      Nothing needs you right now.
    </p>
  );
}

/** The lines are always mounted, because they count themselves; the card shows once one of them has something to say. */
function NeedsYou({
  daemon,
  onPanelFailed,
}: {
  readonly daemon: string;
  readonly onPanelFailed: (panel: string) => void;
}) {
  const { count, failed } = useNeedsTotal();
  const fold = useNeedsFold();
  return (
    <div className="fy-needs" data-needs="" hidden={count === 0 && failed.length === 0}>
      <HomeCard title="Needs you" count={count}>
        <PanelSlot daemon={daemon} slot={HOME_SLOTS.needs} onPanelFailed={onPanelFailed} />
        {fold === undefined ? null : (
          <div className="fy-hm__more">
            <Button aria-expanded={fold.open} onClick={fold.toggle} variant="quiet">
              {fold.open ? 'Show fewer' : `Show ${String(fold.more)} more`}
            </Button>
          </div>
        )}
        {failed.length === 0 ? null : (
          <p className="fy-hm__note" role="status">
            Could not check {failed.length > 3 ? 'everything' : failed.join(' or ')} just now.
          </p>
        )}
      </HomeCard>
    </div>
  );
}

export function HomePage({
  daemon,
  title,
  newFerret,
  holder,
}: {
  readonly daemon: string;
  readonly title: string;
  /** Opens the new-ferret page; absent when that page is off. */
  readonly newFerret?: () => void;
  /** The one panel (`<plugin>.<panel>`) that holds the page while first-run setup is open: everything else waits. */
  readonly holder?: string;
}) {
  const silent = useSilent(daemon);
  const open = holder === undefined;
  const phone = useLayoutMode() === 'drawer';
  // The first-run steps: ONE line over the columns once Setup is done (a phone: above New ferret), or, while Setup holds the page, the card
  // that is all the page draws. One place for both, so the panel is never moved (and re-mounted) when the hold ends.
  const line = (
    <Area area="more" wide air={open ? { side: phone ? 'bottom' : 'top', px: 6 } : undefined}>
      <PanelSlot
        daemon={daemon}
        slot="daemon.status"
        {...(open ? {} : { include: panel => `${panel.plugin}.${panel.id}` === holder })}
      />
    </Area>
  );
  const { expected, onPanelFailed } = useExpectedNeeds(daemon);
  // One tree for held and open, so the panel that lets the page go stays mounted while the rest arrives around it.
  return (
    <NeedsBoard expected={expected}>
      <div className="fy-home" data-held={open ? undefined : ''} data-silent={silent ? '' : undefined}>
        <div className="fy-home__head">
          <h1 title={title}>{title}</h1>
          {phone ? line : null}
          {open && !silent && newFerret !== undefined ? (
            <Button variant="primary" onClick={newFerret}>
              <Plus aria-hidden="true" size={16} />
              New ferret
            </Button>
          ) : null}
          {phone ? null : line}
          {open && !silent ? <Standing /> : null}
        </div>
        <div className="fy-home__columns">
          <div className="fy-home__group" data-group="now">
            {silent ? <NotAnswering /> : null}
            {open ? (
              <>
                <Area area="needs">
                  <NeedsYou daemon={daemon} onPanelFailed={onPanelFailed} />
                </Area>
                <Area area="ferrets">
                  <PanelSlot daemon={daemon} slot={HOME_SLOTS.ferrets} />
                </Area>
              </>
            ) : null}
          </div>
          {open ? (
            <div className="fy-home__group" data-group="rest">
              <Area area="left">
                <PanelSlot daemon={daemon} slot={HOME_SLOTS.left} />
              </Area>
              <Area area="today">
                <PanelSlot daemon={daemon} slot={HOME_SLOTS.today} />
              </Area>
            </div>
          ) : null}
        </div>
        {open ? (
          <Area area="foot">
            <PanelSlot daemon={daemon} slot={HOME_SLOTS.foot} />
          </Area>
        ) : null}
      </div>
    </NeedsBoard>
  );
}
