/**
 * WHOSE ITEM IT IS, at the top of every page of one: in the deck, in the Inbox, over any page, its ferret's own chat too, and where the message box names the
 * ferret as well. A press on the name opens that ferret's chat. What the program asks about no ferret says "Ferretry"; one that a hand wrote for nobody says
 * so, and that nobody reads an answer there, and holds the press that gives it to one: an answer given before goes to that ferret then. What stands beside the name for the way into the chat is handed in as children.
 */
import { NOBODY_LEADS } from '@ferretry/core-asks/contract/v2';
import type { ReactNode } from 'react';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { GiveToFerret } from '../give-to-ferret.tsx';

const nobodyReads = (state: string): string =>
  state === 'open'
    ? 'No ferret has this item, so nobody would read your answer.'
    : state === 'answered'
      ? 'No ferret has this item, so nobody has read your answer.'
      : 'No ferret';

export function ItemWhose({
  runtime,
  subject,
  ferret,
  name,
  chat,
  given,
  mayGive,
  onGiven,
  children,
}: {
  readonly runtime: AgendaRuntime;
  readonly subject: { readonly id: string; readonly type: string; readonly raisedBy: string; readonly state: string };
  readonly ferret: string | undefined;
  /** How that ferret is called; absent where nobody knows it. */
  readonly name: string | undefined;
  /** The address of a ferret's chat. */
  readonly chat: (ferret: string) => string;
  /** Why it has the ferret it has, where it was given to one. */
  readonly given: string | undefined;
  readonly mayGive: boolean;
  /** It has its ferret now: the page reads it again. */
  readonly onGiven: () => void;
  readonly children?: ReactNode;
}) {
  if (subject.type === 'topic') return null;
  const nobody = name === undefined || ferret === undefined || ferret === NOBODY_LEADS;
  const unread = nobody && subject.raisedBy === 'human' && subject.type === 'agenda';
  return (
    <>
      {nobody ? (
        <p className="fy-ask-page__meta" data-ask-ferret="">
          {subject.raisedBy === 'daemon' ? 'Ferretry' : unread ? nobodyReads(subject.state) : 'No ferret'}
        </p>
      ) : (
        <a
          aria-label={`${name}: open the chat`}
          className="fy-ask-page__meta fy-ask-state__ferret"
          data-ask-ferret={ferret}
          href={chat(ferret)}
        >
          {name}
        </a>
      )}
      {nobody ? null : children}
      {unread && mayGive && (subject.state === 'open' || subject.state === 'answered') ? (
        <GiveToFerret id={subject.id} onGiven={onGiven} runtime={runtime} />
      ) : null}
      {given === undefined ? null : (
        <p className="fy-ask-page__meta" data-ask-given="">
          {given}
        </p>
      )}
    </>
  );
}
