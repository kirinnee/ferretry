/**
 * WHAT CHANGED ON AN ITEM, in the words of the page. The terminal's text (`agendaChanges` in Asks' contract) names a round, an action and an option
 * by its id: that is right for a terminal and wrong for a person. This is the page's own list: the SAME parts, names and order as the item's page
 * (What you wanted, Based on, Context, Where we are, What I need, The answers; the names are the one table of `ui/segments.tsx`), and the answers
 * one line each, the name in bold and then its detail, only those that differ. It is PURE, and it takes the item's `page` from both versions when
 * both have one; when only one version has a page it compares the plain fields of both (never a page with nothing).
 */

import { segmentById } from '../shell.ts';
import { afterLine } from './after-line.ts';
import { itemPageOf } from './item-page.ts';

/** One version of an item as "What changed" reads it: the plain document and, when it was written as an item, its page. */
export interface ItemDoc {
  readonly agenda: {
    readonly title: string;
    readonly premise: string;
    readonly context: string;
    readonly whereWeAre: string;
    readonly rounds: readonly { readonly action: unknown; readonly after?: string | undefined }[];
    readonly links: {
      readonly tasks: readonly string[];
      readonly artifacts: readonly { readonly kind: string; readonly title: string; readonly ref: string }[];
    };
  };
  readonly page?: unknown;
  /** Set when the item asks for a permission or a merge: its first part is then named by what it is about, as the page does. */
  readonly request?: unknown;
}

/** One part that differs; a side that is missing was not there in that version. */
export interface ItemChange {
  readonly key: string;
  readonly label: string;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly plain?: true;
}

/** "You asked:" and "Not asked by you:" begin what an older item wrote into `about`: the name says it, so those words are not shown. */
const ASKED = /^\s*(?:you asked|not asked by you)\s*:\s*/iu;
/** The word a ferret writes for a part that is not useful this time. */
const NOT_NEEDED = 'not-needed';

const words = (text: string | undefined): string | undefined => {
  const plain = text?.replace(ASKED, '').trim();
  return plain === undefined || plain === '' || plain === NOT_NEEDED ? undefined : plain;
};

const NOT_ASKED = /^\s*not asked by you\s*:/iu;

const name = (id: 'wanted' | 'based' | 'around' | 'where'): string => segmentById(id).name;

/** The first part is named as the page names it: the ferret's own idea, what this is about (no page, or a request), or what Kirin wanted. */
const wantedName = (doc: ItemDoc): string => {
  const segment = segmentById('wanted');
  if (doc.request !== undefined || itemPageOf({ page: doc.page }) === undefined)
    return segment.otherName ?? segment.name;
  const idea = (doc.page as { idea?: unknown }).idea === true || NOT_ASKED.test(doc.agenda.premise);
  return idea ? (segment.ownIdeaName ?? segment.name) : segment.name;
};

/** What comes after the answer, as the page says it, minus its "Then: " (nothing when the words say that nothing happens). */
const afterText = (doc: ItemDoc): string | undefined =>
  afterLine(doc.agenda.rounds.at(-1)?.after)?.replace(/^Then: /u, '');

interface Action {
  readonly type?: string;
  readonly options?: readonly { readonly id: string; readonly label: string; readonly detail?: string }[];
  readonly recommended?: string;
  readonly why?: string;
  readonly fields?: readonly {
    readonly id: string;
    readonly label: string;
    readonly recommended?: unknown;
    readonly options?: readonly { readonly label: string; readonly description?: string }[];
  }[];
}

interface Line {
  readonly key: string;
  readonly text: string;
}

/** The ferret's picks in a form are a list of words (a single word is read as one). */
const picksOf = (value: unknown): readonly string[] =>
  (Array.isArray(value) ? value : [value]).filter((each): each is string => typeof each === 'string' && each !== '');

const bold = (label: string, detail: string | undefined): string =>
  `**${label}**${detail === undefined || detail === '' ? '' : ` — ${detail}`}`;

/** The answers of an action, one line each, by what a person reads: no ids, no types, no round. */
const answerLines = (action: Action | undefined): readonly Line[] => {
  if (action === undefined) return [];
  switch (action.type) {
    case 'got-it':
      return [{ key: 'got-it', text: '**Got it**' }];
    case 'later':
      return [{ key: 'later', text: '**Later**' }];
    case 'choice': {
      const options = action.options ?? [];
      const pick = options.find(option => option.id === action.recommended);
      return [
        ...options.map(option => ({ key: `option:${option.id}`, text: bold(option.label, option.detail) })),
        ...(pick === undefined
          ? []
          : [{ key: 'pick', text: `My pick: ${pick.label}${action.why === undefined ? '' : `. ${action.why}`}` }]),
      ];
    }
    case 'form':
      return (action.fields ?? []).map(field => ({
        key: `field:${field.id}`,
        text: [
          bold(
            field.label,
            (field.options ?? []).length === 0
              ? undefined
              : (field.options ?? [])
                  .map(option =>
                    option.description === undefined ? option.label : `${option.label} (${option.description})`,
                  )
                  .join(', '),
          ),
          ...(picksOf(field.recommended).length === 0 ? [] : [`My pick: ${picksOf(field.recommended).join(', ')}`]),
        ].join('\n\n'),
      }));
    default:
      return [];
  }
};

/** Only the answers that differ: a line that is the same on both sides is not shown; a line on one side only is. */
const answersChange = (before: Action | undefined, after: Action | undefined): readonly ItemChange[] => {
  const was = answerLines(before);
  const now = answerLines(after);
  const same = (line: Line, others: readonly Line[]): boolean =>
    others.some(other => other.key === line.key && other.text === line.text);
  const removed = was.filter(line => !same(line, now)).map(line => line.text);
  const added = now.filter(line => !same(line, was)).map(line => line.text);
  if (removed.length === 0 && added.length === 0) return [];
  return [
    {
      key: 'answers',
      label: 'The answers',
      ...(removed.length === 0 ? {} : { before: removed.join('\n\n') }),
      ...(added.length === 0 ? {} : { after: added.join('\n\n') }),
    },
  ];
};

const part = (key: string, label: string, before: string | undefined, after: string | undefined): ItemChange[] =>
  before === after
    ? []
    : [{ key, label, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) }];

const linksText = (links: ItemDoc['agenda']['links']): string | undefined => {
  const lines = [
    ...(links.tasks.length === 0 ? [] : [`Linked tasks: ${links.tasks.join(', ')}`]),
    ...links.artifacts.map(artifact => `${artifact.title} — ${artifact.ref}`),
  ];
  return lines.length === 0 ? undefined : lines.join('\n\n');
};

const lastAction = (doc: ItemDoc): Action | undefined => doc.agenda.rounds.at(-1)?.action as Action | undefined;

/** A tab as the page shows it: its title and what it holds (a page of the topic or a document of a task is named, not its ids). */
const tabsOf = (page: NonNullable<ReturnType<typeof itemPageOf>>) =>
  page.tabs.map(tab => ({
    id: tab.id,
    title: tab.kind === 'own' || tab.kind === 'unknown' ? tab.title : undefined,
    text:
      tab.kind === 'own'
        ? tab.body
        : tab.kind === 'topic'
          ? `A page of the topic is shown here: ${tab.topicTab}`
          : tab.kind === 'work'
            ? `The ${tab.work === 'cards' ? 'task list' : tab.work} of ${tab.task} is shown here`
            : undefined,
  }));

/** What the item's own page adds to the plain fields: the parts a ferret wrote on their own. */
const pageText = (doc: ItemDoc) => {
  const page = itemPageOf({ page: doc.page });
  if (page === undefined) return undefined;
  return {
    about: page.leftOut.has('about') ? undefined : words(doc.agenda.premise),
    basis: words(page.basis),
    around: words(page.around),
    where: page.leftOut.has('where') ? undefined : words(doc.agenda.whereWeAre),
    need: page.leftOut.has('need') ? undefined : words(page.need),
    steps:
      page.steps.length === 0
        ? undefined
        : page.steps.map(step => `- ${step.text}${step.detail === undefined ? '' : ` — ${step.detail}`}`).join('\n'),
    sections: page.sections,
    tabs: tabsOf(page),
  };
};

/** The two versions without what is not a change of words: his ticks (they make no version) and the stamp of a reply. */
const sameWords = (before: ItemDoc, after: ItemDoc): boolean => {
  const bare = (doc: ItemDoc): string =>
    JSON.stringify(doc, (key, value: unknown) =>
      key === 'ticks' || key === 'reply' || key === 'request' ? undefined : value,
    );
  return bare(before) === bare(after);
};

/** What Kirin is told when nothing in the list names what moved. */
const SMALL = 'Something small changed that this list does not name.';

/**
 * What changed between two versions of an item, in the order the item's page draws its parts. Both versions have a page: its parts are compared
 * one by one (Based on and Context are two parts, and only the one that changed is shown). Otherwise the plain fields of both are compared under
 * the same names wherever they fit. When the two versions differ in something this list names nothing of, it says so rather than "nothing differs".
 */
export const itemChanges = (before: ItemDoc, after: ItemDoc): readonly ItemChange[] => {
  const was = pageText(before);
  const now = pageText(after);
  const head = [
    ...part('title', 'Title', before.agenda.title, after.agenda.title),
    ...(was === undefined || now === undefined || wantedName(before) === wantedName(after)
      ? []
      : part('whose', 'Whose idea', wantedName(before), wantedName(after))),
  ];
  const answers = [
    ...answersChange(lastAction(before), lastAction(after)),
    ...part('after', 'After your answer', afterText(before), afterText(after)),
  ];
  const tail = [...part('links', 'Links', linksText(before.agenda.links), linksText(after.agenda.links))];
  const wanted = wantedName(after);
  const listed: readonly ItemChange[] =
    was === undefined || now === undefined
      ? [
          ...head,
          ...part('premise', wanted, words(before.agenda.premise), words(after.agenda.premise)),
          ...part('around', name('around'), words(before.agenda.context), words(after.agenda.context)),
          ...part('where-we-are', name('where'), words(before.agenda.whereWeAre), words(after.agenda.whereWeAre)),
          ...answers,
          ...tail,
        ]
      : [
          ...head,
          ...part('premise', wanted, was.about, now.about),
          ...part('basis', name('based'), was.basis, now.basis),
          ...part('around', name('around'), was.around, now.around),
          ...part('where-we-are', name('where'), was.where, now.where),
          ...part('need', 'What I need', was.need, now.need),
          ...part('steps', 'Steps', was.steps, now.steps),
          ...[...new Set([...now.sections, ...was.sections].map(section => section.id))].flatMap(id => {
            const old = was.sections.find(section => section.id === id);
            const next = now.sections.find(section => section.id === id);
            return part(`section:${id}`, (next ?? old)?.title ?? id, old?.body, next?.body);
          }),
          ...answers,
          ...[...new Set([...now.tabs, ...was.tabs].map(tab => tab.id))].flatMap(id => {
            const old = was.tabs.find(tab => tab.id === id);
            const next = now.tabs.find(tab => tab.id === id);
            const shown = next ?? old;
            const title = shown?.title ?? id;
            const renamed = old !== undefined && next !== undefined && old.title !== next.title;
            const label = renamed ? `Tab: ${title}, was: ${old.title ?? id}` : `Tab: ${title}`;
            return renamed && old.text === next.text
              ? [{ key: `tab:${id}`, label, ...(next.text === undefined ? {} : { after: next.text }) }]
              : part(`tab:${id}`, label, old?.text, next?.text);
          }),
          ...tail,
        ];
  return listed.length === 0 && !sameWords(before, after)
    ? [{ key: 'small', label: 'Other', after: SMALL, plain: true }]
    : listed;
};
