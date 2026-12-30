import { agendaTaskKind, agendaTitle } from './agenda-task.ts';
import { type AgendaListSnapshot, type AgendaSnapshot, ResolvedAgendaHeaderSchema } from './agenda.ts';

/** Active and parked items stay complete; every closed item is a header, with no recent-full exception. */
export const agendaListSnapshot = (snapshot: AgendaSnapshot): AgendaListSnapshot => ({
  ...snapshot,
  resolved: snapshot.resolved.map(full => {
    // Through the list's words first, so a header's title (cut from the subject when none was set) never carries an input's own.
    const item = listedItem(full);
    const earlier = [...(item.stages ?? [])].reverse().find(stage => stage.stage !== 'done');
    return ResolvedAgendaHeaderSchema.parse({
      ...item,
      title: agendaTitle(item),
      kind: agendaTaskKind(item),
      projection: 'header',
      lifecycle: 'addressed',
      conversationCount: item.conversationCount ?? item.conversation?.length ?? 0,
      stages: earlier === undefined ? undefined : [earlier],
    });
  }),
});

/**
 * WHAT A COMPRESSED LIST NEVER CARRIES (BREACH, docs/relay-protocol.md §14). An `input` ask's own words can name the
 * secret a paste replaces, how long it is and where it came from, and the same item carries the ferret's own prompt, so
 * compressing the list would put text a ferret chose beside a secret's name and length. A list therefore carries these
 * fixed sentences instead; its facts live in the Vault's own request (the form the owner approves from), and the
 * one-item read keeps the full words.
 */
export const INPUT_LIST_SUBJECT = 'A secure entry is waiting: open it to fill it in';
export const INPUT_LIST_WHY =
  'What it is for, and where it goes, is shown on the input itself when you open it, not in this list.';

/**
 * The one title of an `input` ask that a list does carry: a value that is NOT secret, asked for in a terminal or on a page. The Vault itself writes
 * it, word for word, and it names no target, so a list may say it; "a secure entry" would be untrue beside a window that says "Not secret".
 */
export const PLAIN_INPUT_SUBJECT = 'A ferret needs an answer';

/** What a list calls an `input` ask: that one fixed title, else the covering sentence. Never any other word of the ask. */
export const inputListSubject = (title: string): string =>
  title === PLAIN_INPUT_SUBJECT ? PLAIN_INPUT_SUBJECT : INPUT_LIST_SUBJECT;

/** The words an input card had before an edit, as a list carries them: the fixed sentences, in the fields that were there. */
const listedRevision = <Revision extends { readonly previous: { readonly subject?: string; readonly why?: string } }>(
  revision: Revision,
): Revision => ({
  ...revision,
  previous: {
    ...revision.previous,
    ...(revision.previous.subject === undefined ? {} : { subject: INPUT_LIST_SUBJECT }),
    ...(revision.previous.why === undefined ? {} : { why: INPUT_LIST_WHY }),
  },
});

/**
 * An item as a list carries it: an `input` ask keeps its place and its state, and says nothing about its target, in its
 * words now AND in every earlier wording its edit history kept (`revisions[].previous.subject` and `.why`, which the owner's
 * own edit of an open card leaves behind): the same fixed sentences, in the fields that were there. The one-item read keeps
 * the full item and its history.
 */
export const listedItem = <
  Item extends {
    readonly kind?: string;
    readonly subject: string;
    readonly why: string;
    readonly revisions?:
      | readonly { readonly previous: { readonly subject?: string; readonly why?: string } }[]
      | undefined;
  },
>(
  item: Item,
): Item =>
  item.kind === 'input'
    ? {
        ...item,
        subject: INPUT_LIST_SUBJECT,
        why: INPUT_LIST_WHY,
        ...(item.revisions === undefined ? {} : { revisions: item.revisions.map(listedRevision) }),
      }
    : item;

/** A board as a list read carries it: every active and closed item through {@link listedItem}. */
export const listedBoard = <
  Board extends {
    readonly items: readonly Parameters<typeof listedItem>[0][];
    readonly resolved: readonly Parameters<typeof listedItem>[0][];
  },
>(
  board: Board,
): Board => ({ ...board, items: board.items.map(listedItem), resolved: board.resolved.map(listedItem) });
