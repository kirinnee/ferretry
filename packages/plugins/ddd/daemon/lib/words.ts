import { PLACE_LIMITS, type PlacePlanLine } from '@ferretry/core-asks/contract';
import type { ContextUse, Mark, ProjectContext } from '../../contract/index.ts';

/** Everything ddd says: on a row, on a page, in a plan, to a ferret. Each text fits its place whole, because a place drops one that does not. */

const bytes = (text: string): number => new TextEncoder().encode(text).length;
const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
const and = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
const names = (mark: Mark): string => and(mark.contexts.map(context => context.name));

/** `head` and as many of `parts` as fit `max` letters; the rest is counted. */
function listed(head: string, parts: readonly string[], separator: string, max: number): string {
  for (let shown = parts.length; shown > 0; shown -= 1) {
    const more = parts.length - shown;
    const line = `${head}${parts.slice(0, shown).join(separator)}${more === 0 ? '' : `${separator}and ${more} more`}`;
    if (line.length <= max) return line;
  }
  return clip(`${head}${parts[0] ?? ''}`, max);
}

const useWords = ({ context, for: reason, through }: ContextUse): string => {
  const how = [
    ...(reason === undefined ? [] : [`for ${reason}`]),
    ...(through === undefined ? [] : [`through ${through}`]),
  ];
  return how.length === 0 ? context : `${context} (${how.join(', ')})`;
};

/** The short word on a row, and the whole sentence behind it. */
export const tagOf = (mark: Mark): { readonly text: string; readonly means: string } => {
  const more = mark.contexts.length > 1 ? ', …' : '';
  return {
    text: `${clip(mark.contexts[0]?.name ?? '', PLACE_LIMITS.tagText - more.length)}${more}`,
    means: clip(`Stands in the bounded context ${names(mark)}`, PLACE_LIMITS.tagMeans),
  };
};

/** The lines in a plan: it stays inside, or one line for each step over the border, which is a decision the owner has not made. */
export const planLinesOf = (mark: Mark): readonly PlacePlanLine[] =>
  mark.crossings.length === 0
    ? [{ text: `Stays in ${names(mark)}.` }]
    : [
        { text: `Stands in ${names(mark)}.` },
        ...mark.crossings.map(({ context, why }) => ({
          text: `Crosses into ${context}: ${why}`,
          decision: true as const,
        })),
      ];

/** What a page says: each context in short, then where the border is crossed. */
export const pageLines = (mark: Mark): readonly string[] => [
  ...mark.contexts.flatMap(({ name, desc, folders, uses }) => [
    `${name}: ${desc}`,
    ...(folders.length === 0 ? [] : [listed('What belongs to it: ', folders, ', ', PLACE_LIMITS.line)]),
    ...(uses.length === 0 ? [] : [listed('What it may use: ', uses.map(useWords), '; ', PLACE_LIMITS.line)]),
  ]),
  ...(mark.crossings.length === 0
    ? planLinesOf(mark).map(line => line.text)
    : planLinesOf(mark)
        .slice(1)
        .map(line => line.text)),
];

/** The contexts of a mark as a ferret reads them; `room` is how much is said of each. */
const contextText =
  (room: number) =>
  (context: ProjectContext): string =>
    [
      `${context.name}: ${context.desc}`,
      ...(context.folders.length === 0 || room === 0 ? [] : [listed('Folders: ', context.folders, ', ', room)]),
      ...(context.uses.length === 0 || room === 0 ? [] : [listed('May use: ', context.uses.map(useWords), '; ', room)]),
    ].join('\n');

/** The longest form of a text that fits a border text whole: the folders and uses give way first, the border itself never. */
function fitted(mark: Mark, head: string, tail: string): string {
  const crossings =
    mark.crossings.length === 0
      ? []
      : [`Named crossings: ${mark.crossings.map(({ context, why }) => `${context} (${why})`).join('; ')}`];
  const text = (middle: readonly string[]): string => [head, ...middle, tail].join('\n');
  for (const room of [600, 300, 150, 60, 0]) {
    const whole = text([...mark.contexts.map(contextText(room)), ...crossings]);
    if (bytes(whole) <= PLACE_LIMITS.borderBytes) return whole;
  }
  return text(
    mark.crossings.length === 0 ? [] : [`Named crossings: ${mark.crossings.map(each => each.context).join('; ')}`],
  );
}

/** What the ferret that works on a thing is told at its start. */
export const workText = (mark: Mark, id: string, binary: string): string =>
  fitted(
    mark,
    `${id} stands in the context ${names(mark)} of this project. Stay inside it.`,
    `Must you change something of another context (\`${binary} ddd\` lists them)? Say so before the owner's yes: \`${binary} ddd set ${id} ${mark.contexts.map(context => `"${context.name}"`).join(' ')} --cross "CONTEXT=why"\`, then write the plan. A tiny task says it in its result. A folder of no context (root files, docs, shared tools) is no crossing.`,
  );

/** What its reviewer is told: the same border, and what is a finding. */
export const reviewText = (mark: Mark, id: string, binary: string): string =>
  fitted(
    mark,
    `${id} stands in the context ${names(mark)} of this project.`,
    `A change in a folder of another context (\`${binary} ddd\` lists them) that is no named crossing is a finding. A folder of no context (root files, docs, shared tools) is not one by itself.`,
  );

/** After a verb: the task of a project with contexts names none yet. */
export const askForMark = (
  known: readonly ProjectContext[],
  id: string,
  verb: 'triage' | 'spec',
  binary: string,
): string => {
  const how =
    verb === 'triage'
      ? `Name where ${id} stands before its plan: ${binary} ddd set ${id} CONTEXT (a step into another one: --cross "CONTEXT=why").`
      : `${id} names none, so its plan says nothing of a border: ${binary} ddd set ${id} CONTEXT, then write the plan again.`;
  return `${listed(
    'This project has the contexts ',
    known.map(context => context.name),
    ', ',
    PLACE_LIMITS.says - how.length - 2,
  )}. ${how}`;
};
