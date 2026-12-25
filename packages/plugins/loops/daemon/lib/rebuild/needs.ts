/**
 * WHICH NEED STILL STANDS (pure). The one owner of that question: the judge counts these, the next builder is told these, the
 * reviewers are handed these. A need stands from its weighing until something says it is gone:
 *  - a reviewer of a later round (`--resolved`, `--not-reproduced`: `closed`), or a later weighing (`earlier`, `gone`);
 *  - the named tools, for a mechanical one, once the checks were green on the tidied commit (`tidiedFrom` is written only then);
 *  - a newer need on the same issue, which takes its place;
 *  - a ruling of the lead or the owner on its issue, unless it brings proof no ruling has weighed.
 * A PROVED finding nobody placed (it came after the weighing, or its round never came to one) stands as a need too: a fault somebody
 * showed is never lost because a round ended badly. One its reviewer called small does not: that rule is `classify`'s, the same for every loop.
 */
import {
  type Book,
  type Finding,
  type OpenNeed,
  type Place,
  type RedesignRequest,
  type Ruling,
  bringsNewProof,
  classify,
} from '../../../contract/index.ts';
import type { RoundAt } from './book-store.ts';

/** A round of this plan with every finding raised in it, oldest round first. */
export interface RoundFindings extends RoundAt {
  readonly findings: readonly Finding[];
}

export interface NeedFacts {
  readonly book: Book;
  /** Only rounds built on the plan that stands now, of whatever run generation. */
  readonly rounds: readonly RoundFindings[];
  /** The findings a reviewer's verdict closed. */
  readonly closed: ReadonlySet<string>;
  readonly rulings: readonly Ruling[];
}

type NeedPlace = Extract<Place, { place: 'need' }>;
type Fate = 'open' | 'gone' | 'replaced' | 'tidied' | 'ruled';
interface Judged extends OpenNeed {
  readonly fate: Fate;
}

const sameRound = (a: RoundAt, b: RoundAt): boolean => a.generation === b.generation && a.round === b.round;

const LATE: Pick<NeedPlace, 'why'> = { why: 'A reviewer showed it, and nobody has weighed it yet.' };

/** The finding with the proof the dampener found itself beside the reviewer's. */
const proved = (finding: Finding, place: NeedPlace): Finding =>
  place.proof === undefined ? finding : { ...finding, evidence: [...finding.evidence, place.proof] };

const judged = (facts: NeedFacts): readonly Judged[] => {
  const raised = facts.rounds.map(at => {
    const weighing = facts.book.weighings.find(each => sameRound(each, at))?.weighing;
    const places = weighing?.places ?? [];
    const placed = places.flatMap(place => {
      const finding = at.findings.find(each => each.id === place.finding);
      return place.place === 'need' && finding !== undefined
        ? [{ finding: proved(finding, place), why: place.why, mustHold: place.mustHold, place }]
        : [];
    });
    const late = at.findings
      .filter(finding => classify(finding) === 'need' && !places.some(place => place.finding === finding.id))
      .map(finding => ({ finding, ...LATE, mustHold: finding.text, place: undefined }));
    return { at, weighing, needs: [...placed, ...late] };
  });
  return raised.flatMap(({ at, needs }, index) => {
    const later = raised.slice(index + 1);
    const tidied = facts.book.tries.find(each => sameRound(each, at))?.tidiedFrom !== undefined;
    const fateOf = (finding: Finding, mechanical: boolean): Fate => {
      if (facts.closed.has(finding.id)) return 'gone';
      if (later.some(round => round.weighing?.earlier.some(each => each.finding === finding.id && each.gone) === true))
        return 'gone';
      if (mechanical && tidied) return 'tidied';
      if (later.some(round => round.needs.some(need => need.finding.issue === finding.issue))) return 'replaced';
      const rulings = facts.rulings.filter(each => each.finding.issue === finding.issue && each.round >= at.round);
      const seen = rulings.flatMap(each => each.evidenceSeen);
      return rulings.length > 0 && !bringsNewProof(finding, seen) ? 'ruled' : 'open';
    };
    return needs.map(({ place, ...need }) => ({
      ...need,
      round: at.round,
      fate: fateOf(need.finding, place?.mechanical === true),
    }));
  });
};

/** What stands, this round's first and in the order it was weighed, then the older ones, the newest round first. */
export const openNeeds = (facts: NeedFacts): readonly OpenNeed[] =>
  judged(facts)
    .filter(need => need.fate === 'open')
    .map(({ fate: _fate, ...need }) => need)
    .sort((a, b) => b.round - a.round);

/** What earlier builds were told and this one had right: it must stay so. */
export const settledNeeds = (facts: NeedFacts): readonly string[] => [
  ...new Set(judged(facts).flatMap(need => (need.fate === 'gone' ? [need.mustHold] : []))),
];

/** The open needs of earlier rounds nobody spoke about in this one: no verdict closed them and no finding names their issue again. */
export const unsettled = (open: readonly OpenNeed[], findings: readonly Finding[]): readonly OpenNeed[] =>
  open.filter(need => !findings.some(finding => finding.issue === need.finding.issue));

/** What the reviewers' verbs may close (`need_view`): each open need, and the findings that were merged into it. */
export const needView = (
  book: Book,
  open: readonly OpenNeed[],
): readonly { readonly id: string; readonly mergedInto: string | null }[] => {
  const ids = new Set(open.map(need => need.finding.id));
  const merged = book.weighings.flatMap(each =>
    each.weighing.places.flatMap(place =>
      place.place === 'merged' && ids.has(place.into) && !ids.has(place.finding)
        ? [{ id: place.finding, mergedInto: place.into }]
        : [],
    ),
  );
  return [...[...ids].map(id => ({ id, mergedInto: null })), ...merged];
};

/** The design in force: the last new one of this plan's rounds. A later "keep" keeps it. */
export const designOf = (book: Book, rounds: readonly RoundAt[]): RedesignRequest | undefined => {
  const mine = book.redesigns.filter(each => rounds.some(at => sameRound(at, each))).map(each => each.answer);
  return mine.findLast(answer => answer.answer === 'new') ?? mine.at(-1);
};
