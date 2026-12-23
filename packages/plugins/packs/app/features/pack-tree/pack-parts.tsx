/** The small parts every Pack surface draws the same way: a state dot, a PR chip, a price, a model. */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { costKindOf, formatMemberCost, prChip, shortModel, stateWord, taskRef, toneOf } from '../../lib/pack-model.ts';

type Member = PackRow | PackSelfRow;

/** The state as a dot: filled for working, amber for needs-you, a ring for at-its-prompt, green for done. Never colour alone: the word is beside it. */
export function StateDot({ member }: { readonly member: Member }) {
  return <span aria-hidden="true" className="fy-pk-dot" data-tone={toneOf(member)} />;
}

export function StateWord({ member }: { readonly member: Member }) {
  return (
    <span className="fy-pk-word" data-tone={toneOf(member)}>
      {stateWord(member)}
    </span>
  );
}

/** `#3871 · passing`, or nothing when the ferret has no PR (callers that need the words "no PR" say so themselves). */
export function PrChip({ member, none }: { readonly member: Member; readonly none?: boolean }) {
  if (member.pr === undefined)
    return none === true ? (
      <span aria-label="no PR" className="fy-pk-nopr" role="img" title="no PR">
        —
      </span>
    ) : null;
  const chip = prChip(member.pr);
  return (
    <span className="fy-pk-chip" data-tone={chip.tone}>
      {chip.label}
    </span>
  );
}

export function TaskRef({ member }: { readonly member: Member }) {
  const ref = taskRef(member);
  return ref === undefined ? null : <span className="fy-pk-ref">{ref}</span>;
}

export function ModelName({ model }: { readonly model: string }) {
  return (
    <span className="fy-pk-model" title={model}>
      {shortModel(model)}
    </span>
  );
}

/**
 * What a member cost: the priced figure, or a dash that SAYS WHY (its tooltip and its screen-reader name are the daemon's
 * sentence). Never a zero for "not priced" and never a blank.
 */
export function Cost({ member }: { readonly member: Member }) {
  const spend = member.spend;
  const kind = costKindOf(member);
  if (spend?.costUsd !== undefined) {
    const title =
      kind === 'floor'
        ? `At least this much: ${spend.partial ?? spend.costWhy ?? 'some calls could not be priced.'}`
        : kind === 'running'
          ? 'The cost so far: this ferret is still at work.'
          : 'The cost of the whole session.';
    return (
      <span className="fy-pk-num" data-cost={kind} title={title}>
        {formatMemberCost(member, spend.costUsd)}
      </span>
    );
  }
  if (member.spendHidden === true)
    return (
      <span className="fy-pk-na" data-cost-hidden="" title={member.spendWhy}>
        <span aria-hidden="true">not shown</span>
        <span className="sr-only">{member.spendWhy ?? 'Not shown to this device.'}</span>
      </span>
    );
  const why = spend?.costWhy ?? member.spendWhy ?? 'No cost was read for this ferret.';
  return (
    <span className="fy-pk-na" title={why}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">not priced: {why}</span>
    </span>
  );
}
