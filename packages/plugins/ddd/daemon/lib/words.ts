import { PLACE_LIMITS, type PlacePlanLine } from '@ferretry/core-asks/contract';
import {
  type Crossing,
  CONTEXT_LIMITS,
  type ContextUse,
  type Mark,
  type MarkTag,
  type ProjectContext,
} from '../../contract/index.ts';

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
export const tagOf = (mark: Mark): MarkTag => {
  const more = mark.contexts.length > 1 ? ', …' : '';
  return {
    text: `${clip(mark.contexts[0]?.name ?? '', CONTEXT_LIMITS.tag - more.length)}${more}`,
    means: clip(`Stands in the bounded context ${names(mark)}`, CONTEXT_LIMITS.tagMeans),
  };
};

const crossingLine = ({ context, why }: Crossing): PlacePlanLine => ({
  text: `Crosses into ${context}: ${why}`,
  decision: true,
});

/** What a plan says when no door is named for a crossing. */
const NO_DOOR = 'no door named yet';

/** The door a crossing goes through: what the contexts of the mark say they may use of the other one, or that none is named. */
const doorLine = (mark: Mark, { context }: Crossing): PlacePlanLine => ({
  text: clip(
    `Door into ${context}: ${mark.contexts.flatMap(each => each.uses).find(use => use.context === context)?.through ?? NO_DOOR}`,
    PLACE_LIMITS.line,
  ),
});

/**
 * The lines in a plan, under "Where it stands": the part with its own sentence (a thing in one part says what it is; in several, only which),
 * then one line for each step over the border, which is a decision the owner has not made, and behind it the door that step goes through.
 * At most {@link PLACE_LIMITS.planLines}: a crossing is never left out, a door is when there is no room.
 */
export const planLinesOf = (mark: Mark): readonly PlacePlanLine[] => {
  const [only] = mark.contexts;
  const sentence = mark.contexts.length === 1 && only !== undefined ? `: ${only.desc}` : '.';
  const first = {
    text: clip(
      `${mark.crossings.length === 0 ? 'Stays in' : 'Stands in'} ${names(mark)}${sentence}`,
      PLACE_LIMITS.line,
    ),
  };
  const room = PLACE_LIMITS.planLines - 1 - mark.crossings.length;
  return [
    first,
    ...mark.crossings.flatMap((each, at) => [crossingLine(each), ...(at < room ? [doorLine(mark, each)] : [])]),
  ];
};

/** Whether a plan says this line of ours: a row of its own, a decision with its mark. */
const standsIn = (markdown: string, line: PlacePlanLine): boolean =>
  markdown.split('\n').some(row => row.trimEnd() === `- ${line.text}${line.decision === true ? ' (new)' : ''}`);

/** The mark with only the crossings its plan names: one that was named after the owner's yes is not agreed. */
export const agreedIn = (mark: Mark, markdown: string | undefined): Mark => ({
  ...mark,
  crossings: markdown === undefined ? [] : mark.crossings.filter(each => standsIn(markdown, crossingLine(each))),
});

/** After a plan: the crossings it does not name, though its ferret did. A place may be left out, so what the yes must cover is looked at. */
export const missingFrom = (mark: Mark, markdown: string, id: string, binary: string): string | undefined => {
  const missing = mark.crossings.filter(each => !standsIn(markdown, crossingLine(each)));
  return missing.length === 0
    ? undefined
    : listed(
        `The plan of ${id} does not name a crossing, so no yes covers it. Write it again with \`${binary} task spec\`. Missing: `,
        missing.map(each => each.context),
        ', ',
        PLACE_LIMITS.says,
      );
};

/**
 * What a page says: each context in short, then each step over the border. That a thing stays inside is never said here: a page may show the marks
 * of several tasks, and only the plan of one speaks for it.
 */
export const pageLines = (mark: Mark): readonly string[] => [
  ...mark.contexts.flatMap(({ name, desc, folders, uses }) => [
    `${name}: ${desc}`,
    ...(folders.length === 0 ? [] : [listed('What belongs to it: ', folders, ', ', PLACE_LIMITS.line)]),
    ...(uses.length === 0 ? [] : [listed('What it may use: ', uses.map(useWords), '; ', PLACE_LIMITS.line)]),
  ]),
  ...mark.crossings.slice(0, CONTEXT_LIMITS.crossings).map(each => crossingLine(each).text),
  ...(mark.crossings.length > CONTEXT_LIMITS.crossings
    ? [`And ${String(mark.crossings.length - CONTEXT_LIMITS.crossings)} more crossings.`]
    : []),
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
    `${id} stands in the context ${names(mark)} of this project. Stay inside it. Begin each step of your plan's Approach with its context: "${mark.contexts[0]?.name ?? ''}: …".`,
    `Must you change something of another context (\`${binary} ddd\` lists them)? Say so before the owner's yes: \`${binary} ddd set ${id} ${mark.contexts.map(context => `"${context.name}"`).join(' ')} --cross "CONTEXT=why"\`, then write the plan. A tiny task says it in its result. A folder of no context (root files, docs, shared tools) is no crossing.`,
  );

/** What its reviewer is told: the same border, and what is a finding. */
export const reviewText = (mark: Mark, id: string, binary: string): string =>
  fitted(
    mark,
    `${id} stands in the context ${names(mark)} of this project.`,
    `A change in a folder of another context (\`${binary} ddd\` lists them) that is no named crossing is a finding of its own, never minor. A folder of no context (root files, docs, shared tools) is not one by itself.`,
  );

/** What the page of a task says where the project has no file naming its parts: where the owner is, and the words to send. */
export const noPartsYet = (file: string): string =>
  `This project has no parts yet. Ask a ferret: Name the parts of this project in ${file}.`;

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
