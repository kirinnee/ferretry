/**
 * THE WORDS OF "APPROVE THE DESIGN" (pure). The yes is for ONE stored version, so every word here is read from that version: its list of pages, its
 * decisions and its first page. Words of a ferret stand behind "The design says" and are written so that Markdown hides nothing of them.
 */
import { clipAtWord, MAX_ITEM_TAB_BODY } from '@ferretry/core-asks/contract/v2';
import { asWritten } from '../../../contract/index.ts';
import type { DesignItem } from './design-ports.ts';
import { writtenPages } from './written-pages.ts';

export interface DesignItemWords {
  readonly premise: string;
  readonly context: string;
  readonly whereWeAre: string;
  readonly tabs: { id: string; title: string; body: string }[];
}

const NAME_LENGTH = 48;
const DECISIONS_SHOWN = 5;
const DECISION_LENGTH = 160;
/** What a list of a hundred long names may take of the tab, and what is left for the first page. */
const LIST_ROOM = 9_000;

/** Why the rules bring a design to the owner, for the reasons a person has to weigh. The others only say whose idea it was. */
const REASON_WORDS: Readonly<Partial<Record<string, string>>> = {
  'crossed-bound': 'Its Discovery went past a limit you agreed to before.',
  'hard-to-undo-risk': 'The work can touch data, money or something people use now, or is hard to undo.',
  'design-unsettled': 'You were asked about an earlier version and did not say yes to it.',
};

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

const decisionsOf = (item: DesignItem): readonly string[] => {
  const { decisions } = item.body;
  if (decisions.length === 0) return [];
  const more = decisions.length - DECISIONS_SHOWN;
  // No id among the item's own words: the page is called what it is called.
  const titleOf = (id: string): string => asWritten(item.body.content.pages.find(page => page.id === id)?.title ?? id);
  return [
    [
      decisions.length === 1
        ? 'The design makes a decision you have not made yet, in its own words:'
        : `The design makes ${String(decisions.length)} decisions you have not made yet, in its own words:`,
      '',
      ...decisions
        .slice(0, DECISIONS_SHOWN)
        .map(each => `- ${asWritten(clipAtWord(each.words, DECISION_LENGTH))} (on the page “${titleOf(each.page)}”)`),
      ...(more > 0 ? [`- and ${String(more)} more on its pages`] : []),
    ].join('\n'),
  ];
};

export const designItemWords = (item: DesignItem): DesignItemWords => {
  const { content, reasons } = item.body;
  const name = `“${clipAtWord(item.task.title, NAME_LENGTH)}”`;
  const count = pagesWord(content.pages.length);
  const list = listOf(item);
  const head = `Version ${String(item.version)}, ${count}. Your yes is for this version.`;
  const [first = '', ...rest] = writtenPages(item.first, MAX_ITEM_TAB_BODY - LIST_ROOM - 1_500);
  const cut = rest.length > 0 ? '\n\n---\n\nThis page goes on on the task’s page.' : '';
  return {
    premise: `The design for ${name} waits for your yes: ${count}.`,
    context: 'Say whether this is how it shall be. All its pages are in the tab Design of the task.',
    whereWeAre: [
      ...(item.inForce === undefined
        ? []
        : [`Version ${String(item.inForce)} counts until you say yes to this one. Nobody stops working meanwhile.`]),
      `The design has ${count}. Its first page is “${asWritten(content.pages[0]?.title ?? '')}”.`,
      ...reasons.flatMap(reason => REASON_WORDS[reason.code] ?? []),
      ...decisionsOf(item),
    ].join('\n\n'),
    tabs: [{ id: 'design', title: 'Design', body: `${head}\n\n${list}\n\n---\n\n${first}${cut}` }],
  };
};
