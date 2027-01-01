/**
 * THE WORDS OF "APPROVE THE SPEC" (pure). The owner says yes to one stored version of one plan, so the item shows THAT text: what will be
 * done and what is hard to undo on its first screen, and the whole plan, word for word, in the tab Spec.
 *
 * The plan is a ferret's text and the rest is the program's: every ferret word stands behind "The plan says", and is written as the board shows
 * every text that is approved (`contract/work/plan-letters.ts`).
 */

import { clipAtWord, clipText, MAX_ITEM_TAB_BODY } from '@ferretry/core-asks/contract/v2';
import { everySignSeen } from '@ferretry/std';
import { quotedWhole, wholeName } from './whole-words.ts';
import {
  ADDED_SECTION,
  addedIn,
  type ApprovalReason,
  asWritten,
  longerThanAny,
  newDecisionsIn,
  type OpenedCode,
  type PrLink,
  type RiskTag,
  specSectionList,
  undecidedIn,
  type WrittenLine,
  writtenLines,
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
  /** What became of a design the owner never said yes to: it stands first, because this plan is asked about for that reason. */
  readonly design?: string | undefined;
  /** The pull requests of the task that are open already: the yes is said with them in sight. */
  readonly pulls?: readonly Pick<PrLink, 'url' | 'number'>[] | undefined;
}

export interface PlanItemWords {
  readonly premise: string;
  readonly whereWeAre: string;
  readonly context: string;
  readonly tabs: { id: string; title: string; body: string }[];
}

/** The first line of an item is one plain paragraph: the task's name stands in it only whole, and the plan's goal only whole, under it. */
/** A list shows 160 letters of the first line (`NOTICE_LINE_LENGTH`): the line with its longest name still fits. */
const NAME_ROOM = 100;
const GOAL_ROOM = 600;
/** How many goals the first screen lists, and how long one may be: the rest is in the tab. */
const GOALS_SHOWN = 5;
const GOAL_LENGTH = 140;
/** How many of the decisions marked new it names: a yes is the yes to them, so they are read here and not only in the tab. */
const DECISIONS_SHOWN = 3;
/** Room kept in every tab for the program's own lines and a code block closed and opened again. */
const TAB_ROOM = MAX_ITEM_TAB_BODY - 500;
const LINE_ROOM = Math.floor(TAB_ROOM / 5) - 100;
/** All pages together: an item keeps its tabs a second time as plain text, and that text has a limit of its own. */
const PAGES_ROOM = 56_000;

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

/**
 * How the paragraph begins that says what to look at before a yes, for a spec and for a design. The Agenda's page finds it by these words
 * (`yes-warnings.ts`): what changes stored data, costs money, touches security, goes past a limit or is hard to undo it says beside the yes.
 */
export const noteBeforeYes = (sentences: readonly string[]): string => `**Before you say yes:** ${sentences.join(' ')}`;

/** What the item says when the plan calls every decision the owner's own or a rule's. */
const CLAIMED = 'The spec says its decisions are yours already, or follow a rule: check them in the tab Spec.';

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
            ? 'The spec makes a decision you have not made yet, in its own words:'
            : `The spec makes ${String(decided.length)} decisions you have not made yet, in its own words:`,
        ];
  return [
    noteBeforeYes([...reasons, ...which]),
    ...(decided.length === 0
      ? []
      : [
          [
            ...decided.slice(0, DECISIONS_SHOWN).map(listed),
            ...(more > 0 ? [`- and ${String(more)} more, in the tab Spec`] : []),
            ...(claimed > 0
              ? [
                  `- and ${String(claimed)} that the spec calls yours already, or a rule: check ${claimed === 1 ? 'it' : 'them'} in the tab Spec`,
                ]
              : []),
          ].join('\n'),
        ]),
  ];
};

const whatWillBeDone = (markdown: string): string => {
  const goals = goalsOf(markdown);
  if (goals.length === 0)
    return 'The spec names no goals: nothing in it says when the work is done. Read the tab Spec.';
  const more = goals.length - GOALS_SHOWN;
  return [
    'The spec says this will be done:',
    '',
    ...goals.slice(0, GOALS_SHOWN).map(listed),
    ...(more > 0 ? [`- and ${String(more)} more, in the tab Spec`] : []),
  ].join('\n');
};

const LINE_END = /\r\n|\r|\n/u;
/** The longest line, cut before it is written: a sign written out is five at most (`&amp;`), so the line still fits a page and no sign is parted from what it stands for. */
const cutLines = (text: string): string =>
  everySignSeen(text)
    .split(LINE_END)
    .flatMap(line => {
      const pieces = [];
      for (let rest = line; ; ) {
        const piece = clipText(rest, LINE_ROOM);
        pieces.push(piece);
        rest = rest.slice(piece.length);
        if (rest === '') return pieces;
      }
    })
    .join('\n');

/**
 * The lines as pages, none longer than a tab may be: the whole plan, never a part of it. A code block that runs over the end of a page is closed there
 * and opened again on the next.
 */
const pagesOf = (written: readonly WrittenLine[]): readonly string[] => {
  const pages: string[] = [];
  let lines: string[] = [];
  let size = 0;
  let open: OpenedCode | undefined;
  const turn = (): void => {
    if (open !== undefined) lines.push(open.mark);
    pages.push(lines.join('\n'));
    lines = open === undefined ? [] : [open.line];
    size = open === undefined ? 0 : open.line.length + 1;
  };
  for (const { text, opens, closes } of written) {
    if (size > 0 && size + text.length + 1 > TAB_ROOM) turn();
    lines.push(text);
    size += text.length + 1;
    if (closes === true) open = undefined;
    else if (opens !== undefined) open = opens;
  }
  pages.push(lines.join('\n'));
  return pages;
};

/** The whole text as one code block, whose mark is longer than any the text holds. */
const asCode = (text: string): string => {
  const mark = longerThanAny(text);
  return `${mark}\n${text}\n${mark}`;
};

const planTabs = (markdown: string): PlanItemWords['tabs'] => {
  const text = markdown.trim() === '' ? 'The spec is empty.' : cutLines(markdown);
  const written = pagesOf(writtenLines(text));
  // A plan made almost only of marks doubles when each is shown. A code block shows them all without that.
  const pages =
    written.reduce((sum, page) => sum + page.length, 0) > PAGES_ROOM ? pagesOf(writtenLines(asCode(text))) : written;
  const title = (at: number): string => (at === 0 ? 'Spec' : `Spec, part ${String(at + 1)}`);
  return pages.map((page, at) => ({
    id: at === 0 ? 'plan' : `plan-${String(at + 1)}`,
    title: title(at),
    body: [
      at === 0 ? 'The whole spec. Your yes is for this text.\n\n---\n\n' : '',
      page,
      at + 1 < pages.length ? `\n\n---\n\nIt goes on in the tab “${title(at + 1)}”.` : '',
    ].join(''),
  }));
};

/** The most pull requests that are named; the rest are counted. */
const MAX_PULLS = 3;
/** That work was done before this yes, and where it is. Nothing of it is merged. */
const begunLine = (pulls: PlanItemInput['pulls'] = []): readonly string[] => {
  if (pulls.length === 0) return [];
  const links = pulls.slice(0, MAX_PULLS).map(pull => `[pull request ${String(pull.number)}](${pull.url})`);
  const more = pulls.length > MAX_PULLS ? ` and ${String(pulls.length - MAX_PULLS)} more` : '';
  return [`Work on it has begun already and is not merged: ${links.join(', ')}${more}.`];
};

/** The most letters other plugins' plain lines take on the item's first page; the rest are counted, and stand in the spec whole. */
const ADDED_ROOM = 600;

/** What other plugins added to the plan, one line each, but for its decisions: those are read under "Before you say yes". */
const addedLines = (markdown: string): readonly string[] => {
  const lines = addedIn(markdown).filter(line => line.decision !== true);
  let room = ADDED_ROOM;
  const shown = lines.filter(line => {
    room -= line.text.length;
    return room >= 0;
  });
  const more = lines.length - shown.length;
  return lines.length === 0
    ? []
    : [
        [
          ...shown.map(line => asWritten(line.text)),
          ...(more === 0 ? [] : [`${String(more)} more under "${ADDED_SECTION}" in the spec.`]),
        ].join('\n\n'),
      ];
};

export const planItemWords = (input: PlanItemInput): PlanItemWords => {
  const name = wholeName(input.name, NAME_ROOM);
  const tabs = planTabs(input.markdown);
  const where = tabs.length === 1 ? 'the tab Spec' : `the tabs ${tabs.map(tab => tab.title).join(' and ')}`;
  return {
    // One plain paragraph that says what it is; the plan's own goal, if it fits, whole on lines of its own under it.
    premise: [
      `The spec for ${name === undefined ? 'a task' : `the task ${name}`} waits for your yes.`,
      ...quotedWhole(input.goal, GOAL_ROOM),
    ].join('\n'),
    whereWeAre: [
      'The spec waits for your yes.',
      ...(input.design === undefined ? [] : [asWritten(input.design)]),
      ...begunLine(input.pulls),
      ...(input.fits === undefined ? [] : [asWritten(input.fits)]),
      whatWillBeDone(input.markdown),
      ...(input.loop === undefined ? [] : [asWritten(input.loop)]),
      ...addedLines(input.markdown),
      ...beforeYouSayYes(input),
    ].join('\n\n'),
    context: `Say whether this is what you want. The whole spec is in ${where}.`,
    tabs,
  };
};
