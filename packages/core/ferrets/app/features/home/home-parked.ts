/**
 * THE FERRETS PARKED ON THE PERSON THAT NOBODY ELSE NAMES, as pure decisions over the ferret list: a ferret that declared a wait for
 * the owner ("waiting: you to approve") says so in "Ferrets now", and the page's head must not say "Nothing needs you" above it.
 *
 * - Agenda ON (`knowsWho`): `ferrets.needs-you` says which ferrets have an ask on the owner and Agenda draws those lines, so only a
 *   parked ferret WITHOUT an ask is drawn here.
 * - Agenda OFF: no ask can be matched to a ferret, so a parked one is drawn only while the page says nothing else waits.
 */
import type { FerretNeedsYou, ListedFerret } from '../../../contract/index.ts';
import { ferretTitles } from '../../lib/ferret-title.ts';
import { parkedOnPerson, waitsWords } from './home-ferrets-model.ts';

/** The most lines before one says how many more ferrets wait. */
export const HOME_PARKED_CAP = 4;

export interface ParkedLine {
  readonly key: string;
  readonly title: string;
  readonly why: string;
  /** The ferret to open; `undefined` for the line that opens the list. */
  readonly ferret: string | undefined;
}

const instantMs = (instant: string): number => {
  const ms = Date.parse(instant);
  return Number.isFinite(ms) ? ms : 0;
};

export function parkedLines(
  ferrets: readonly ListedFerret[],
  needing: ReadonlyMap<string, FerretNeedsYou>,
): readonly ParkedLine[] {
  const parked = ferrets
    .filter(ferret => parkedOnPerson(ferret) && !needing.has(ferret.id) && ferret.state !== 'stopped')
    .sort((a, b) => instantMs(b.stateAt) - instantMs(a.stateAt) || a.id.localeCompare(b.id));
  const shown: ParkedLine[] = parked.slice(0, HOME_PARKED_CAP).map(ferret => ({
    key: `parked:${ferret.id}`,
    title: ferretTitles(ferret).title,
    why: waitsWords(ferret),
    ferret: ferret.id,
  }));
  const rest = parked.length - shown.length;
  return rest <= 0
    ? shown
    : [
        ...shown,
        {
          key: 'parked-more',
          title: `${String(rest)} more ${rest === 1 ? 'ferret waits' : 'ferrets wait'} for you`,
          why: 'They are parked until you answer.',
          ferret: undefined,
        },
      ];
}
