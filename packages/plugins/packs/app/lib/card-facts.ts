/**
 * THE FOUR FIGURES ON A PACK CARD — turns, tokens, context, cost — as words a person reads in one line:
 * `turns 9 · tokens 8.1M · context 84% · ~$5.98`.
 *
 * A figure the daemon did not measure is the words "not measured", and one this device may not read is "not shown": never a
 * zero. The cost keeps its marks (`~` while the ferret works, `≥` for a floor). Why a figure is missing is the daemon's own
 * sentence, kept in `why` for a tooltip and for a screen reader.
 */
import type { PackRow, PackSelfRow } from '../../contract/index.ts';
import { figuresOf, formatMemberCost, formatTokens } from './pack-model.ts';

type Member = PackRow | PackSelfRow;

interface CardFact {
  readonly label: 'turns' | 'tokens' | 'context' | 'cost';
  readonly value: string;
  /** The figure is not a reading: the value is words (`not measured`), not a number. */
  readonly missing: boolean;
}

export interface CardFacts {
  readonly facts: readonly CardFact[];
  /** The daemon's sentence on why a figure is missing, or `undefined` when everything was measured. */
  readonly why: string | undefined;
}

export function factsOf(member: Member): CardFacts {
  const spend = member.spend;
  const absent = member.spendHidden === true ? 'not shown' : 'not measured';
  const floor = spend?.partial === undefined ? '' : '≥';
  const context = member.context;
  const fact = (label: CardFact['label'], value: string | undefined): CardFact =>
    value === undefined ? { label, value: absent, missing: true } : { label, value, missing: false };
  return {
    facts: [
      fact('turns', spend === undefined ? undefined : `${floor}${spend.turns}`),
      fact(
        'tokens',
        spend === undefined ? undefined : `${floor}${formatTokens(spend.inputTokens + spend.outputTokens)}`,
      ),
      fact('context', context === undefined ? undefined : `${Math.round(context.percent)}%`),
      fact('cost', spend?.costUsd === undefined ? undefined : formatMemberCost(member, spend.costUsd)),
    ],
    why: figuresOf(member).why,
  };
}

/** Everything a card shows of a member, as one string: two reads that give the same stamp draw the same card. */
export const stampOf = (member: Member): string =>
  JSON.stringify([
    member.id,
    member.name,
    member.model,
    member.state,
    member.ferretState,
    member.last?.text,
    member.spend,
    member.context,
    member.spendHidden,
    member.spendWhy,
    member.contextWhy,
    member.task?.ref,
    member.pr,
  ]);
