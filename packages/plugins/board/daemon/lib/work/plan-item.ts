/**
 * THE WORDS OF "APPROVE THE PLAN" (pure). The owner says yes to one stored version of one plan, so the item shows THAT text: what will be
 * done and what is hard to undo on its first screen, and the whole plan, word for word, in the tab Plan.
 *
 * The plan is a ferret's text and the rest is the program's: every ferret word stands behind "The plan says", and {@link asWritten} keeps
 * Markdown from eating or hiding a character of it (an `_` read as italics would show the owner another plan than the one approved).
 */

import { clipAtWord, clipText, MAX_ITEM_TAB_BODY } from '@ferretry/core-asks/contract/v2';
import {
  addedIn,
  type ApprovalReason,
  newDecisionsIn,
  type RiskTag,
  specSectionList,
  undecidedIn,
} from '../../../contract/index.ts';

export interface PlanItemInput {
  /** The task's name, in one line. */
  readonly name: string;
  /** The plan's goal (its first section's words), or '' when it says none. */
  readonly goal: string;
  /** The stored text of the version the yes is for. */
  readonly markdown: string;
  readonly riskTags: readonly RiskTag[];
  /** Why the rules bring this plan to the owner: the codes of the reasons. */
  readonly reasons: readonly string[];
  /** How the plan fits the open work (joins, replaces, waits for, stands alone), one line each: it stands before the goals. */
  readonly fits?: string | undefined;
  /** Whether the work is checked in a loop, and why, in one line: it stands under the goals. */
  readonly loop?: string | undefined;
}

export interface PlanItemWords {
  readonly premise: string;
  readonly whereWeAre: string;
  readonly context: string;
  readonly tabs: { id: string; title: string; body: string }[];
}

/** The first line of an item is read in lists and notices too: one short line. */
const PREMISE_LENGTH = 160;
const NAME_LENGTH = 48;
/** How many goals the first screen lists, and how long one may be: the rest is in the tab. */
const GOALS_SHOWN = 5;
const GOAL_LENGTH = 140;
/** How many of the decisions marked new it names: a yes is the yes to them, so they are read here and not only in the tab. */
const DECISIONS_SHOWN = 3;
/** Room kept in every tab for the program's own lines and a code block closed and opened again. */
const TAB_ROOM = MAX_ITEM_TAB_BODY - 500;
const LINE_ROOM = TAB_ROOM / 2;
/** All pages together: an item keeps its tabs a second time as plain text, and that text has a limit of its own. */
const PAGES_ROOM = 56_000;

const CODE_SPAN = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/gu;

const escaped = (text: string): string =>
  text
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/gu, '\\\\')
    // A `_` inside a word is only a `_`; a `*` or `~` with a space on both sides is only itself.
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/(?<=\S)[*~]|[*~](?=\S)/gu, '\\$&')
    // A comment or a tag would be hidden, though the ferret that builds reads it.
    .replace(/</gu, '\\<')
    // `[name]: address` is a definition, drawn nowhere; `[words](address)` hides the address, and `&#39;` is drawn as another character.
    .replace(/\[/gu, '\\[')
    .replace(/&(?=#?[\p{L}\p{N}]+;)/gu, '\\&')
    .replace(/`/gu, '\\`');

/** `draw` for everything but the code spans, which stay as they are: they are looked for FIRST, so no mark inside one is read as Markdown. */
const outsideCode = (text: string, draw: (words: string) => string): string => {
  let out = '';
  let from = 0;
  for (const span of text.matchAll(CODE_SPAN)) {
    out += draw(text.slice(from, span.index)) + span[0];
    from = span.index + span[0].length;
  }
  return out + draw(text.slice(from));
};

/** Text that a Markdown page draws letter for letter; a code span stays one, because nothing inside it is eaten. */
export const asWritten = (text: string): string => outsideCode(text, escaped);

/** The goals under "Done when", without their ids; a line that is no list item is still a goal the plan names. */
const goalsOf = (markdown: string): readonly string[] => {
  const list = specSectionList(markdown, 'Done when');
  if (list === undefined) return [];
  return [...list.items.filter(item => item.top).map(item => item.text), ...list.prose]
    .map(text => text.replace(/^[`*_]*G[0-9]+[`*_]*\s*[:.)–-]\s*/u, '').trim())
    .filter(text => text !== '');
};

/** What a risk mark of the task means to a person. A mark with no line here is no reason to stop and look. */
const RISK_WORDS: Partial<Record<RiskTag, string>> = {
  money: 'It can spend money.',
  data: 'It changes stored data.',
  security: 'It touches sign-in or security.',
  prod: 'It changes something people use now.',
  'hard-to-undo': 'It is hard to undo.',
};
/** The rules that name a real reason. The others only say whose idea it was. */
const REASON_WORDS: Readonly<Partial<Record<string, string>>> = {
  'new-decision': 'It makes a decision you have not made yet.',
  'crossed-bound': 'It goes past a limit you agreed to before.',
  'step-without-undo': 'It has a step that names no way back.',
} satisfies Partial<Record<ApprovalReason['code'], string>>;

const reasonLines = (input: PlanItemInput, named: boolean): readonly string[] => [
  ...input.riskTags.flatMap(tag => RISK_WORDS[tag] ?? []),
  ...input.reasons.filter(code => !named || code !== 'new-decision').flatMap(code => REASON_WORDS[code] ?? []),
];

/** One line of a list, letter for letter. A word before the text keeps one that starts like a list, a heading or a quote from being read as one. */
const listed = (text: string): string =>
  `- ${asWritten(clipAtWord(text, GOAL_LENGTH)).replace(/^(\d*)([-+>#.)])/u, '$1\\$2')}`;

/** What the item says when the plan calls every decision the owner's own or a rule's. */
const CLAIMED = 'The plan says its decisions are yours already, or follow a rule: check them in the tab Plan.';

/** Why to look before the yes, and WHICH decisions are new, in the plan's own words: "a decision you have not made" alone says nothing. */
const beforeYouSayYes = (input: PlanItemInput): readonly string[] => {
  const asked = input.reasons.includes('new-decision');
  const undecided = asked ? undecidedIn(input.markdown) : [];
  const decided = undecided.filter(words => words.trim() !== '');
  // Rows that say, at their front, they are the owner's or a rule's. The approval does not read that, and nobody checked it: they are counted.
  const claimed = asked ? newDecisionsIn(input.markdown).length - undecided.length : 0;
  const reasons = [
    ...reasonLines(input, claimed + decided.length > 0),
    ...(claimed > 0 && decided.length === 0 ? [CLAIMED] : []),
  ];
  if (reasons.length + decided.length === 0) return [];
  const more = decided.length - DECISIONS_SHOWN;
  const which =
    decided.length === 0
      ? []
      : [
          decided.length === 1
            ? 'The plan makes a decision you have not made yet, in its own words:'
            : `The plan makes ${String(decided.length)} decisions you have not made yet, in its own words:`,
        ];
  return [
    `**Before you say yes:** ${[...reasons, ...which].join(' ')}`,
    ...(decided.length === 0
      ? []
      : [
          [
            ...decided.slice(0, DECISIONS_SHOWN).map(listed),
            ...(more > 0 ? [`- and ${String(more)} more, in the tab Plan`] : []),
            ...(claimed > 0
              ? [
                  `- and ${String(claimed)} that the plan calls yours already, or a rule: check ${claimed === 1 ? 'it' : 'them'} in the tab Plan`,
                ]
              : []),
          ].join('\n'),
        ]),
  ];
};

const whatWillBeDone = (markdown: string): string => {
  const goals = goalsOf(markdown);
  if (goals.length === 0)
    return 'The plan names no goals: nothing in it says when the work is done. Read the tab Plan.';
  const more = goals.length - GOALS_SHOWN;
  return [
    'The plan says this will be done:',
    '',
    ...goals.slice(0, GOALS_SHOWN).map(listed),
    ...(more > 0 ? [`- and ${String(more)} more, in the tab Plan`] : []),
  ].join('\n');
};

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

/**
 * The plan's lines as pages, none longer than a tab may be: the whole plan, never a part of it. A code block is drawn as it is; one that
 * runs over the end of a page is closed there and opened again on the next.
 */
const pagesOf = (markdown: string, shown: (line: string) => string): readonly string[] => {
  const pages: string[] = [];
  let lines: string[] = [];
  let size = 0;
  let fence: { readonly mark: string; readonly line: string } | undefined;
  const turn = (): void => {
    if (fence !== undefined) lines.push(fence.mark);
    pages.push(lines.join('\n'));
    lines = fence === undefined ? [] : [fence.line];
    size = fence === undefined ? 0 : fence.line.length + 1;
  };
  for (const raw of markdown.split(/\r\n|\r|\n/u)) {
    const mark = FENCE.exec(raw);
    const closes =
      fence !== undefined &&
      mark?.[2]?.trim() === '' &&
      mark[1]?.[0] === fence.mark[0] &&
      (mark[1]?.length ?? 0) >= fence.mark.length;
    const opens =
      fence === undefined && mark?.[1] !== undefined && !(mark[1].startsWith('`') && (mark[2] ?? '').includes('`'));
    const text = fence !== undefined || opens ? raw : shown(raw);
    let rest = text;
    do {
      const piece = clipText(rest, LINE_ROOM);
      if (size > 0 && size + piece.length + 1 > TAB_ROOM) turn();
      lines.push(piece);
      size += piece.length + 1;
      rest = rest.slice(piece.length);
    } while (rest !== '');
    if (closes) fence = undefined;
    else if (opens) fence = { mark: mark?.[1] ?? '```', line: raw.slice(0, 200) };
  }
  pages.push(lines.join('\n'));
  return pages;
};

// Bold that stands as a word of its own. In a path like "src/**/tests/**" the stars are characters of the path.
const BOLD = /((?<![^\s(])\*\*(?=\S)[^*]+?(?<=\S)\*\*(?![^\s.,;:!?)]))/u;
const withBold = (words: string): string =>
  words
    .split(BOLD)
    .map((part, at) => (at % 2 === 1 ? `**${escaped(part.slice(2, -2))}**` : escaped(part)))
    .join('');

/** One line of the plan outside a code block: its list mark and its bold stay Markdown, every other character is shown. */
const planLine = (line: string): string => {
  const [, lead = '', rest = ''] = /^(\s*(?:[-*+]\s+)?)(.*)$/su.exec(line) ?? [];
  return lead + outsideCode(rest, withBold);
};

const planTabs = (markdown: string): PlanItemWords['tabs'] => {
  const text = markdown.trim() === '' ? 'The plan is empty.' : markdown;
  const written = pagesOf(text, planLine);
  // A plan made almost only of marks doubles when each is shown: then the whole plan counts more than its marks.
  const pages =
    written.reduce((sum, page) => sum + page.length, 0) > PAGES_ROOM ? pagesOf(text, line => line) : written;
  const title = (at: number): string => (at === 0 ? 'Plan' : `Plan, part ${String(at + 1)}`);
  return pages.map((page, at) => ({
    id: at === 0 ? 'plan' : `plan-${String(at + 1)}`,
    title: title(at),
    body: [
      at === 0 ? 'The whole plan. Your yes is for this text.\n\n---\n\n' : '',
      page,
      at + 1 < pages.length ? `\n\n---\n\nIt goes on in the tab “${title(at + 1)}”.` : '',
    ].join(''),
  }));
};

/** What other plugins added to the plan, one line each, but for its decisions: those are read under "Before you say yes". */
const addedLines = (markdown: string): readonly string[] => {
  const lines = addedIn(markdown).filter(line => line.decision !== true);
  return lines.length === 0 ? [] : [lines.map(line => asWritten(line.text)).join('\n\n')];
};

export const planItemWords = (input: PlanItemInput): PlanItemWords => {
  const name = `“${clipAtWord(input.name, NAME_LENGTH)}”`;
  const lead = `The plan for ${name}: `;
  const goal = clipAtWord(input.goal, PREMISE_LENGTH - lead.length);
  const tabs = planTabs(input.markdown);
  const where = tabs.length === 1 ? 'the tab Plan' : `the tabs ${tabs.map(tab => tab.title).join(' and ')}`;
  return {
    premise: goal === '' ? `The plan for ${name} waits for your yes.` : `${lead}${asWritten(goal)}`,
    whereWeAre: [
      ...(input.fits === undefined ? [] : [asWritten(input.fits)]),
      whatWillBeDone(input.markdown),
      ...(input.loop === undefined ? [] : [asWritten(input.loop)]),
      ...addedLines(input.markdown),
      ...beforeYouSayYes(input),
    ].join('\n\n'),
    context: `Say whether this is what you want. The whole plan is in ${where}.`,
    tabs,
  };
};
