/**
 * THE PACK AS AN INDENTED LIST, for a phone or a narrow column: a ferret per two lines (name, model, price / state, card,
 * PR), indented by depth. Tap opens its chat; a long press (or a right-click) shows its last report with Open chat and, when
 * it waits on you, Reply. A ferret that needs you shows its question under its name. Long packs are paged.
 */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { figuresOf, heldBack, toneOf, totalsOf } from '../../lib/pack-model.ts';
import { Button } from '../../ui.ts';
import { CostNote, costLegend } from './pack-ledger.tsx';
import { Cost, ModelName, PrChip, StateDot, StateWord, TaskRef } from './pack-parts.tsx';
import { useLongPress } from './use-long-press.ts';
import { usePaged } from './use-paged.ts';

type Member = PackRow | PackSelfRow;

function ListRow({
  member,
  depth,
  startedBy,
  here,
  onOpen,
  onReport,
}: {
  readonly member: Member;
  readonly depth: number;
  /** The name of the ferret that started this one, when the table names it. */
  readonly startedBy?: string | undefined;
  /** This is the ferret the pack was opened for. */
  readonly here?: boolean;
  readonly onOpen: (id: string) => void;
  readonly onReport: (id: string) => void;
}) {
  const { handlers, consumed } = useLongPress(() => onReport(member.id));
  const needs = toneOf(member) === 'needs';
  const figures = figuresOf(member);
  return (
    <li
      className="fy-pk-prow"
      data-pack-row={member.id}
      data-tone={toneOf(member)}
      style={{ paddingLeft: Math.min(depth, 4) * 14 }}
    >
      <button
        {...handlers}
        aria-label={`${member.name}, ${toneOf(member)}. Open its chat. Long press for its last report.`}
        className="fy-pk-prow-main"
        onClick={() => {
          if (!consumed()) onOpen(member.id);
        }}
        onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            onReport(member.id);
          }
        }}
        type="button"
      >
        <span className="fy-pk-prow-a">
          <StateDot member={member} />
          <b title={member.name}>{member.name}</b>
          <ModelName model={member.model} />
          <span className="fy-pk-prow-cost">
            <Cost member={member} />
          </span>
        </span>
        {startedBy === undefined && here !== true ? null : (
          <span className="fy-pk-by-line">
            {startedBy === undefined ? null : <span data-pack-started-by="">started by {startedBy}</span>}
            {here === true ? (
              <span className="fy-pk-here-chip" data-pack-here="">
                You are here
              </span>
            ) : null}
          </span>
        )}
        <span className="fy-pk-prow-m">
          <StateWord member={member} />
          <TaskRef member={member} />
          <PrChip member={member} none />
        </span>
        <span className="fy-pk-prow-f" data-pack-figures="" title={figures.cached ?? figures.why}>
          <span>{figures.turns}</span> · <span>{figures.tokens}</span> · <span>{figures.context}</span>
        </span>
      </button>
      {needs && member.last !== undefined ? (
        <div className="fy-pk-ask">
          <q>{member.last.text}</q>
          <Button className="fy-pk-reply" onClick={() => onOpen(member.id)} size="sm" variant="quiet">
            Reply
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export function PhoneList({
  above = [],
  members,
  depths,
  onOpen,
  onReport,
}: {
  /** The ferrets above the asked one, oldest first: listed first and not counted in the pack. */
  readonly above?: readonly Member[];
  readonly members: readonly Member[];
  readonly depths: ReadonlyMap<string, number>;
  readonly onOpen: (id: string) => void;
  readonly onReport: (id: string) => void;
}) {
  const { shown, more } = usePaged(members.length, `${members.length}:${members[0]?.id ?? ''}`);
  const note = heldBack(shown, members.length, 'ferrets');
  // A dash is never unexplained, and a phone has no hover: the reason a price is missing is one line under the list.
  const drawn = members.slice(0, shown);
  const totals = totalsOf(drawn);
  const names = new Map([...above, ...members].map(member => [member.id, member.name] as const));
  const startedBy = (member: Member): string | undefined =>
    member.parent === undefined ? undefined : names.get(member.parent);
  return (
    <div data-pack-list="">
      <ul className="fy-pk-plist">
        {above.map((member, index) => (
          <ListRow
            depth={index}
            key={member.id}
            member={member}
            onOpen={onOpen}
            onReport={onReport}
            startedBy={startedBy(member)}
          />
        ))}
        {members.slice(0, shown).map(member => (
          <ListRow
            depth={above.length + (depths.get(member.id) ?? 0)}
            here={member.id === members[0]?.id}
            key={member.id}
            member={member}
            onOpen={onOpen}
            onReport={onReport}
            startedBy={startedBy(member)}
          />
        ))}
      </ul>
      {note === undefined ? null : (
        <p className="fy-pk-note" data-pack-held="list">
          {note}.{' '}
          <Button onClick={more} size="sm" variant="quiet">
            Show more
          </Button>
        </p>
      )}
      {costLegend(totals) === '' ? null : (
        <div className="fy-pk-note" data-pack-price-note="">
          <CostNote members={drawn} totals={totals} />
        </div>
      )}
      <p className="fy-pk-hint">Tap → its chat · long-press → last report</p>
    </div>
  );
}
