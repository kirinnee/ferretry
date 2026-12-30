/**
 * WHAT ELSE IS OPEN (`beside` in the answer to an item a ferret made, `POST /v1/agendas`): the open questions of the other ferrets of its
 * project, the likely ones first and then the newest. Titles and words are other ferrets' and the owner's: masked, cut and on one line.
 */
export interface OpenBeside {
  /** How many are open; with `more` at least so many. */
  readonly count: number;
  readonly more?: true | undefined;
  readonly items: readonly {
    readonly id: string;
    readonly from: string;
    readonly title: string;
    readonly words: string;
  }[];
}

/**
 * The list as a ferret reads it, under the line that says its item was made. One question a ferret can answer ("would one answer settle both?"),
 * and no is the safe reply: a wrong join takes a question off the owner's list, a double costs him one more.
 * @param tells the item asks nothing (a Got it), so the question is whether the owner is told twice
 */
export function openBesideText(made: string, beside: OpenBeside, tells = false, binary = 'fy'): string {
  const rest = beside.count - beside.items.length;
  const merge = `${binary} agenda merge ${made} --into <its number> --same`;
  return [
    `Open with the owner from other ferrets of your project (${String(beside.count)}${beside.more === true ? ' or more' : ''}), the likeliest first:`,
    ...beside.items.map(item => `^${item.id} «${item.title}» (${item.from}): "${item.words}"`),
    ...(rest > 0 ? [`and ${String(rest)} more`] : []),
    tells
      ? `Does one of these already tell the owner this? Then: ${merge} (your words go along). Only the same subject, or not sure: leave yours as it is.`
      : `Would ONE answer of the owner settle yours and one of these? Then: ${merge} (your words go along, the answer reaches you too). Only the same subject, or not sure: leave yours as it is.`,
  ].join('\n');
}
