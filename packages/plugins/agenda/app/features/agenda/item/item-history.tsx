/**
 * HISTORY, the third folded line under an item (owner, 28 Dec 2026: "the said before, it should also show what the agent reply to it, so we can see a full
 * convo for this specific agenda"): the whole talk in order of time, the owner's side as today's "Your answer" card and the ferret's side as prose under its
 * name, with the time. READ ONLY WHEN OPENED (this component is only drawn while the line is open) and READ ONLY: no button here answers anything.
 *
 * - A reply he put away (Dismiss, Later) is no answer and is not drawn, as in "Said before".
 * - A code or a password is never drawn: the card says "You answered". (The daemon keeps no word of one; this says it once more where it is drawn.)
 * - What a ferret wrote is text: `WorkProse` checks every link in it, and nothing in it is HTML.
 * - An older round keeps the words he had read then (the daemon gives them; this only draws them). What was never kept says so, and is never made up.
 */
import { useEffect, useState } from 'react';
import type { AgendaRound } from '../../../lib/agenda-round.ts';
import { agendaCall } from '../../../lib/agenda-call.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import type { FerretName } from '../../../lib/ferret-names.ts';
import { pacificMoment } from '../../../lib/ask-time.ts';
import { WorkProse } from '../../../shell.ts';
import { answeredLead } from '../answered-by.ts';
import { YourAnswer } from '../your-answer.tsx';
import { type ItemTalk, type ItemTalkEntry, ItemTalkSchema } from '@ferretry/core-asks/contract/v2';
import { AGENDA_TALK } from '../../../lib/agenda-wire.ts';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly talk: ItemTalk };

type Rounds = AgendaRound['agenda']['rounds'];
interface Replied {
  readonly reply?: { readonly answer?: { readonly effect?: string } };
}

/** The reply of a round that counts as an answer: not put away. */
const answeredOf = (rounds: Rounds, round: number): Rounds[number] | undefined => {
  const each = rounds[round - 1];
  const reply = (each as Replied | undefined)?.reply;
  return reply === undefined || reply.answer?.effect === 'dismiss' ? undefined : each;
};

/** How many answers an item carries by its own rounds, for the number on the line before the talk is read. */
export const answeredCount = (round: AgendaRound): number =>
  round.agenda.rounds.filter((_, at) => answeredOf(round.agenda.rounds, at + 1) !== undefined).length;

/**
 * Whether what was typed in that reply is never drawn: the route says so (`held`, the same for the page, show and MCP), and the item's own Request for a code
 * covers the round it is on NOW. An earlier round is not held by what the item asks for now.
 */
const heldWords = (round: AgendaRound, entry: Extract<ItemTalkEntry, { kind: 'reply' }>): boolean =>
  entry.held === true || (entry.round === round.agenda.rounds.length && round.request?.cause === 'code');

export function ItemHistory({
  runtime,
  round,
  names,
  onShowInChat,
}: {
  readonly runtime: AgendaRuntime;
  readonly round: AgendaRound;
  readonly names: ReadonlyMap<string, FerretName>;
  readonly onShowInChat?: ((entry: ItemTalkEntry) => void | boolean) | undefined;
}) {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  const [again, setAgain] = useState(0);
  const id = round.id;
  const client = runtime.client;
  const version = round.etag;
  // The talk is read again when the item moves (an answer that comes while History is open), and what stands is kept meanwhile: a read that fails
  // then changes nothing on screen, and "Reading the talk" shows only before the first one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is the press of Try again and `version` the item's own move: each reads once more
  useEffect(() => {
    let live = true;
    agendaCall(client, AGENDA_TALK, { params: { id } }).then(
      body => {
        if (!live) return;
        const parsed = ItemTalkSchema.safeParse(body);
        const talk: ItemTalk | undefined = parsed.success ? parsed.data : undefined;
        setRead(held =>
          talk !== undefined ? { kind: 'ready', talk } : held.kind === 'ready' ? held : { kind: 'failed' },
        );
      },
      () => {
        if (live) setRead(held => (held.kind === 'ready' ? held : { kind: 'failed' }));
      },
    );
    return () => {
      live = false;
    };
  }, [client, id, again, version]);

  if (read.kind === 'reading')
    return (
      <p aria-live="polite" className="fy-item-talk__note" data-item-talk-reading="">
        Reading the talk…
      </p>
    );
  if (read.kind === 'failed')
    return (
      <div className="fy-item-talk__note" data-item-talk-failed="" role="alert">
        <span>The talk couldn’t be read.</span>{' '}
        <button
          className="fy-item-talk__again"
          onClick={() => {
            setRead({ kind: 'reading' });
            setAgain(count => count + 1);
          }}
          type="button"
        >
          Try again
        </button>
      </div>
    );
  const { entries, left, older } = read.talk;
  const drawn = entries.flatMap((entry, at) => {
    const node = entryNode(entry, at, round, names);
    return node === null ? [] : [{ entry, at, node }];
  });
  return (
    <div className="fy-item-talk" data-item-talk="">
      {left > 0 ? (
        <p className="fy-item-talk__note" data-item-talk-left="">
          {left === 1 ? '1 older message is not shown.' : `${left} older messages are not shown.`}
        </p>
      ) : null}
      {older ? (
        <p className="fy-item-talk__note" data-item-talk-older="">
          Still older messages are no longer kept.
        </p>
      ) : null}
      {drawn.length === 0 && left === 0 && !older ? (
        <p className="fy-item-talk__note" data-item-talk-empty="">
          Nothing was said here yet.
        </p>
      ) : null}
      {drawn.map(({ entry, at, node }) => (
        // The talk only grows at the end, so an entry's place is its identity.
        <div className="fy-item-talk__entry" data-item-talk-entry={entry.kind} key={`${at}:${entry.kind}`}>
          {node}
          {onShowInChat === undefined || entry.kind === 'not-kept' ? null : (
            <button
              className="fy-item-talk__chat"
              data-item-talk-chat=""
              onClick={() => onShowInChat(entry)}
              type="button"
            >
              Show in the chat
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** A ferret by the name the machine knows it by: one that ended and is gone stands by its raw id, which says nothing to a reader, so it is "The ferret". */
const whoOf = (by: string, names: ReadonlyMap<string, FerretName>): string => names.get(by)?.callsign ?? 'The ferret';

const entryNode = (entry: ItemTalkEntry, at: number, round: AgendaRound, names: ReadonlyMap<string, FerretName>) => {
  if (entry.kind === 'not-kept')
    return (
      <p className="fy-item-talk__note" data-item-talk-not-kept="">
        {`${whoOf(entry.by, names)}’s answer was not kept.`}
      </p>
    );
  if (entry.kind === 'answer') {
    const when = Number.isNaN(new Date(entry.at).getTime()) ? undefined : pacificMoment(entry.at);
    const who = whoOf(entry.by, names);
    return (
      <section aria-label={who} className="fy-item-talk__ferret" data-item-talk-ferret="">
        <p className="fy-item-talk__head">
          <span className="fy-item-talk__who">{who}</span>
          {when === undefined ? null : <time className="fy-item-talk__time">{when}</time>}
        </p>
        <WorkProse docKey={`agenda:${round.id}:talk:${at}`} text={entry.words} />
      </section>
    );
  }
  const each = answeredOf(round.agenda.rounds, entry.round);
  if (each === undefined) {
    // A round that is not among the item's (cut, or an older program wrote it) is said, never left out without a word. A round he put away is no answer.
    return entry.round > round.agenda.rounds.length ? (
      <p className="fy-item-talk__note" data-item-talk-not-kept="">
        Your answer was not kept.
      </p>
    ) : null;
  }
  if (heldWords(round, entry))
    return (
      <section aria-label="Your answer" className="fy-your-answer" data-ask-given="" data-ask-part="yours" data-held="">
        <div className="fy-your-answer__head">
          <h2 className="fy-ask-part__label">Your answer</h2>
        </div>
        <p className="fy-your-answer__text">You answered</p>
      </section>
    );
  // Each reply is read as the page would read it if it were the last: its own action and its own reply.
  const alone = {
    ...round,
    action: each.action,
    closedAs: undefined,
    agenda: { ...round.agenda, rounds: [each] },
  } as AgendaRound;
  return <YourAnswer facts={undefined} lead={answeredLead(alone, names)} question={undefined} round={alone} />;
};
