/**
 * THE WORDS OF A HELD-CHANGE WINDOW, in the owner's own terms (decided 2026-12-28 with the owner's order that every request is a window):
 * the TITLE is the question ("Let ferrets install tools without asking?", or "Allow 3 changes?"), never a file name; UNDER it one small
 * line says who asked ("Asked by wren" or "You changed this just now"). The file's name, the exact change and what No puts back stand in
 * a folded "Details". Pure: nothing here reads or draws.
 */
import type { ConfigPending } from './api.ts';

/** The title: the question a person answers. The daemon's own sentences keep every number and name; this only turns the common shapes into a question. */
export function questionOf(pending: Pick<ConfigPending, 'changes' | 'removal'>): string {
  if (pending.removal === true) return 'Remove this settings file?';
  if (pending.changes.length > 1) return `Allow ${pending.changes.length} changes?`;
  const only = (pending.changes[0] ?? '').trim();
  const lets = /^lets (?:agents|ferrets) (.+)$/iu.exec(only);
  if (lets?.[1] !== undefined) return `Let ferrets ${lets[1]}?`;
  const turns = /^turns (.+) (on|off)$/iu.exec(only);
  if (turns?.[1] !== undefined && turns[2] !== undefined) return `Turn ${turns[1]} ${turns[2]}?`;
  return 'Allow this change?';
}

/** The words of the yes: it says how many changes it lets through, as the title counts them. */
export const allowWords = (pending: Pick<ConfigPending, 'changes'>): string =>
  pending.changes.length > 1 ? `Allow these ${pending.changes.length} changes` : 'Allow this change';

/** Whether the title already says the whole change (one sentence in a known shape), so the list under it would only repeat it. */
export const titleSaysIt = (pending: Pick<ConfigPending, 'changes' | 'removal'>): boolean =>
  pending.removal !== true && pending.changes.length === 1 && questionOf(pending) !== 'Allow this change?';

/**
 * The small line under the title: who made it, in a few plain words, and NEVER folded: it is the one fact a person must see before pressing
 * Allow. A change nobody can name says so ("Changed outside Ferretry, not known by whom"). A removal names its file here, because the title
 * cannot.
 */
export function askedBy(
  pending: Pick<ConfigPending, 'ownSave' | 'ferretName' | 'alsoOwnSave' | 'alsoOutside' | 'removal' | 'path'>,
): string {
  const ferret = pending.ferretName;
  const outside = pending.alsoOutside === true;
  let who: string;
  if (ferret !== undefined) {
    // A ferret's change that somebody else went over: say every other hand, never only the ferret.
    const you = pending.alsoOwnSave === true;
    const more =
      you && outside
        ? 'changed by you and outside Ferretry too'
        : you
          ? 'changed by you too'
          : outside
            ? 'changed outside Ferretry too'
            : '';
    who = `Asked by ${ferret}${more === '' ? '' : `, and ${more}`}`;
  } else if (pending.ownSave === true) {
    who = `You changed this just now${outside ? ', and it was changed outside Ferretry too' : ''}`;
  } else {
    who = 'Changed outside Ferretry, not known by whom';
  }
  return `${pending.removal === true ? `${pending.path}: ` : ''}${who}`;
}
