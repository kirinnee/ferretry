/**
 * ONE FERRET AS A CARD OF THE PACK PAGE: its name (a real link to its chat), the model, how it is doing, what it last said in
 * one line, turns · tokens · context · cost, and — when it started ferrets itself — a button that folds them: "3 more below"
 * (with a dot when one of them, at any depth, needs you) and "Hide 3" once open.
 *
 * The same markup is the Graph and the List: it is a real nested list, so a screen reader meets the family the way a sighted
 * reader does and the button says `aria-expanded`. The first row under "you are here" is a full card; the ones it started are
 * small cards INSIDE it, and a small card folds its own the same way at no smaller text size.
 *
 * A card is memoised on what it shows (`stampOf`) and on its branch: a read that changes one ferret draws that one card again,
 * and a folded branch has no cards at all. Everything a card needs from the page comes through one stable context.
 */
import { createContext, memo, useContext } from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { factsOf, stampOf } from '../../lib/card-facts.ts';
import { helperWord } from '../../lib/helper-state.ts';
import type { Branch } from '../../lib/pack-fold.ts';
import { shortModel, toneOf } from '../../lib/pack-model.ts';
import { Button, RouteLink } from '../../ui.ts';
import { PrChip, TaskRef } from '../pack-tree/pack-parts.tsx';

type Member = PackRow | PackSelfRow;

/** What a card asks of the page. The value must be stable: a changing one would draw every card again. */
export interface CardActions {
  readonly hrefOf: (id: string) => string | undefined;
  readonly open: (id: string) => void;
  readonly toggle: (id: string) => void;
  /** The full last report of a ferret (the one-line quote is a button for it). */
  readonly report: (id: string) => void;
  /** The ferret whose details are shown: what the "Details of …" button on a tree card asks for. */
  readonly select: (id: string) => void;
}
export const CardActionsContext = createContext<CardActions | undefined>(undefined);
export const useActions = (): CardActions => {
  const actions = useContext(CardActionsContext);
  if (actions === undefined) throw new Error('A pack box is drawn outside its page');
  return actions;
};

export function MemberName({ member, className }: { readonly member: Member; readonly className?: string }) {
  const actions = useActions();
  const href = actions.hrefOf(member.id);
  return href === undefined ? (
    <span className={className ?? 'fy-pg-name'}>{member.name}</span>
  ) : (
    <RouteLink
      className={`${className ?? 'fy-pg-name'} fy-pg-link`}
      data-pack-open={member.id}
      onNavigate={() => actions.open(member.id)}
      to={href}
    >
      {member.name}
    </RouteLink>
  );
}

export function StateLabel({ member }: { readonly member: Member }) {
  return (
    <span className="fy-pg-state" data-tone={toneOf(member)}>
      <i aria-hidden="true" className="fy-pg-dot" />
      {helperWord(member)}
    </span>
  );
}

function Said({ member }: { readonly member: Member }) {
  const actions = useActions();
  const text = member.last?.text;
  if (text === undefined) return null;
  return (
    <button
      aria-label={`${member.name} last said: ${text}. Open the whole report`}
      className="fy-pg-said"
      data-pack-said={member.id}
      onClick={() => actions.report(member.id)}
      title={text}
      type="button"
    >
      “{text}”
    </button>
  );
}

/** A ferret waiting on you shows a Reply: it opens its chat, where the question is. */
function Reply({ member }: { readonly member: Member }) {
  const actions = useActions();
  return toneOf(member) === 'needs' ? (
    <Button className="fy-pg-reply" onClick={() => actions.open(member.id)} size="sm" variant="quiet">
      Reply
    </Button>
  ) : null;
}

function Facts({ member }: { readonly member: Member }) {
  const { facts, why } = factsOf(member);
  return (
    <p className="fy-pg-facts" data-pack-figures="" title={why}>
      {facts.map((fact, index) => (
        <span className={index >= facts.length - 2 ? 'fy-pg-keep' : undefined} key={fact.label}>
          {index === 0 ? '' : ' · '}
          {fact.label === 'cost' ? '' : `${fact.label} `}
          <b data-missing={fact.missing ? '' : undefined}>{fact.value}</b>
        </span>
      ))}
    </p>
  );
}

function Fold({ branch }: { readonly branch: Branch }) {
  const actions = useActions();
  if (branch.count === 0) return null;
  const id = branch.member.id;
  return (
    <button
      aria-controls={`fy-pg-kids-${id}`}
      aria-expanded={branch.open}
      className="fy-pg-fold"
      data-pack-fold={id}
      onClick={() => actions.toggle(id)}
      type="button"
    >
      <svg aria-hidden="true" height="12" viewBox="0 0 12 12" width="12">
        <path
          d="M2 4.5 6 8.5 10 4.5"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.8"
        />
      </svg>
      {branch.open ? `Hide ${branch.below}` : `${branch.below} more below`}
      {!branch.open && branch.needsBelow ? <i className="fy-pg-flag" title="One of them needs you" /> : null}
    </button>
  );
}

const sameBranch = (a: Branch, b: Branch): boolean =>
  a.open === b.open &&
  a.count === b.count &&
  a.below === b.below &&
  a.needsBelow === b.needsBelow &&
  stampOf(a.member) === stampOf(b.member) &&
  a.kids.length === b.kids.length &&
  a.kids.every((kid, index) => sameBranch(kid, b.kids[index] as Branch));

function Kids({ branch }: { readonly branch: Branch }) {
  return branch.kids.length === 0 ? null : (
    <ul className="fy-pg-sub" id={`fy-pg-kids-${branch.member.id}`}>
      {branch.kids.map(kid => (
        <MiniCard branch={kid} key={kid.member.id} />
      ))}
    </ul>
  );
}

/** A ferret started by a card: smaller in size of the box, never in size of text. It folds its own the same way. */
const MiniCard = memo(
  function MiniCard({ branch }: { readonly branch: Branch }) {
    const { member } = branch;
    return (
      <li className="fy-pg-mini" data-node={member.id} data-tone={toneOf(member)}>
        <div className="fy-pg-mini-top">
          <MemberName member={member} />
          <StateLabel member={member} />
          <span className="fy-pg-mini-cost">{factsOf(member).facts[3]?.value}</span>
        </div>
        <span className="fy-pg-model">{shortModel(member.model)}</span>
        <Said member={member} />
        <Reply member={member} />
        <Fold branch={branch} />
        <Kids branch={branch} />
      </li>
    );
  },
  (a, b) => sameBranch(a.branch, b.branch),
);

/** A ferret of the first row: the full card. */
export const HelperCard = memo(
  function HelperCard({ branch }: { readonly branch: Branch }) {
    const { member } = branch;
    return (
      <li className="fy-pg-card" data-first-card="" data-node={member.id} data-tone={toneOf(member)}>
        <div className="fy-pg-top">
          <MemberName member={member} />
          <StateLabel member={member} />
        </div>
        <span className="fy-pg-model" title={member.model}>
          {shortModel(member.model)}
        </span>
        <Said member={member} />
        <Reply member={member} />
        <Facts member={member} />
        {member.task === undefined && member.pr === undefined ? null : (
          <span className="fy-pg-refs">
            <TaskRef member={member} />
            <PrChip member={member} />
          </span>
        )}
        <Fold branch={branch} />
        <Kids branch={branch} />
      </li>
    );
  },
  (a, b) => sameBranch(a.branch, b.branch),
);
