/**
 * THE WORDS OF "APPROVE THE DESIGN" (pure). The yes is for ONE stored version, so every word here is read from that version: its list of pages
 * and its decisions. No page stands in the item's own words: all of them are read in the Board's view of the design, which shows them whole.
 * Words of a ferret stand behind "The design makes" and are written so that Markdown hides nothing of them.
 */
import { clipAtWord, MAX_ITEM_TAB_BODY } from '@ferretry/core-asks/contract/v2';
import { asWritten } from '../../../contract/index.ts';
import type { DesignItem } from './design-ports.ts';
import { noteBeforeYes } from './plan-item.ts';
import { wholeName } from './whole-words.ts';

export interface DesignItemWords {
  readonly premise: string;
  readonly context: string;
  readonly whereWeAre: string;
  readonly tabs: { id: string; title: string; body: string }[];
}

/** A list shows 160 letters of the first line: the line with its longest name and count still fits. */
const NAME_ROOM = 90;
const DECISIONS_SHOWN = 5;
const DECISION_LENGTH = 160;
/** What the list of pages may take of the tab: the rest is for the item's own lines. */
const LIST_ROOM = MAX_ITEM_TAB_BODY - 1_000;

/** Why the rules bring a design to the owner, for the reasons a person has to weigh. The others only say whose idea it was. */
const REASON_WORDS: Readonly<Partial<Record<string, string>>> = {
  'crossed-bound': 'Its Discovery went past a limit you agreed to before.',
  'money-or-live': 'The work can touch money or something people use now.',
  'hard-to-undo-risk': 'The work changes stored data, or is hard to undo.',
  'design-unsettled': 'You were asked about an earlier version and did not say yes to it.',
};

/** Where the pages are read. The words are true in the item, whose tab Design is the Board's own view of them, and on the task's page. */
const READ_THEM = 'Read its pages in the tab Design before you say yes.';

const pagesWord = (count: number): string => (count === 1 ? '1 page' : `${String(count)} pages`);

const listOf = (item: DesignItem): string => {
  const lines: string[] = [];
  let group: string | undefined;
  for (const page of item.body.content.pages) {
    if (page.group !== group) {
      group = page.group;
      if (group !== undefined) lines.push('', `**${asWritten(group)}**`, '');
    }
    lines.push(`- &${item.task.id}/${page.id} ${asWritten(page.title)}`);
  }
  const text = lines.join('\n').trim();
  // Cut between two lines, never inside a name.
  return text.length <= LIST_ROOM
    ? text
    : `${text.slice(0, text.lastIndexOf('\n', LIST_ROOM)).trimEnd()}\n\nThe list goes on on the task’s page.`;
};

/** Why to look before the yes, and which decisions are new, in the design's own words: last in the item, as a spec's (`plan-item.ts`). */
const beforeYouSayYes = (item: DesignItem): readonly string[] => {
  const { decisions } = item.body;
  const reasons = item.body.reasons.flatMap(reason => REASON_WORDS[reason.code] ?? []);
  if (decisions.length === 0) return reasons.length === 0 ? [] : [noteBeforeYes(reasons)];
  const more = decisions.length - DECISIONS_SHOWN;
  // No id among the item's own words: the page is called what it is called.
  const titleOf = (id: string): string => asWritten(item.body.content.pages.find(page => page.id === id)?.title ?? id);
  return [
    noteBeforeYes([
      ...reasons,
      decisions.length === 1
        ? 'The design makes a decision you have not made yet, in its own words:'
        : `The design makes ${String(decisions.length)} decisions you have not made yet, in its own words:`,
    ]),
    [
      ...decisions
        .slice(0, DECISIONS_SHOWN)
        .map(each => `- ${asWritten(clipAtWord(each.words, DECISION_LENGTH))} (on the page “${titleOf(each.page)}”)`),
      ...(more > 0 ? [`- and ${String(more)} more on its pages`] : []),
    ].join('\n'),
  ];
};

export const designItemWords = (item: DesignItem): DesignItemWords => {
  const { content } = item.body;
  const name = wholeName(item.task.title, NAME_ROOM);
  const count = pagesWord(content.pages.length);
  const list = listOf(item);
  const head = `Version ${String(item.version)}, ${count}. Your yes is for this version.`;
  return {
    premise: `The design for ${name === undefined ? 'a task' : `the task ${name}`} waits for your yes: ${count}.`,
    context: `Say whether this is how it shall be. ${READ_THEM}`,
    whereWeAre: [
      ...(item.inForce === undefined
        ? []
        : [`Version ${String(item.inForce)} counts until you say yes to this one. Nobody stops working meanwhile.`]),
      `The design has ${count}. Its first page is “${asWritten(content.pages[0]?.title ?? '')}”.`,
      ...beforeYouSayYes(item),
    ].join('\n\n'),
    // Never the id `design`: the Agenda takes such a tab for the item's own copy of the text, and lets the yes be pressed when it was read.
    tabs: [{ id: 'pages', title: 'Its pages', body: `${head} This is only the list. ${READ_THEM}\n\n${list}` }],
  };
};
