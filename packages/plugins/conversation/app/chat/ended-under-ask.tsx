/**
 * WHY THE MESSAGE BOX UNDER AN OPEN ITEM IS SHUT, and how to go on: the item's ferret has finished, or was stopped. On the ferret's own
 * page its state and Resume stand in the header; an item shows neither, so it says so here and leads there. Beside buttons it says no more
 * than is true of them: an answer that goes to this ferret starts it again; what a plugin does with its answer is not known here.
 */

import { daemonHomeHref } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';

/** The words between the ferret's state and the link, by who gets an answer pressed on the item. */
const THEN = {
  ferret: '. Your answer above starts it again; to write to it, ',
  plugin: '. To write to it, ',
  none: ', so it takes no messages now. To write to it, ',
} as const;

export function EndedUnderAsk({
  daemon,
  ferret,
  name,
  finished,
  answersGoTo,
  onNavigate,
}: {
  readonly daemon: string;
  readonly ferret: string;
  /** What the ferret is called. */
  readonly name: string;
  /** It said its work was done; otherwise it was stopped. */
  readonly finished: boolean;
  /** Who gets an answer pressed on the item; `none` when it has no button to press. */
  readonly answersGoTo: keyof typeof THEN;
  readonly onNavigate?: (to: string) => void;
}) {
  return (
    <p className="m-0 px-3 py-1.5 text-sm text-fg" data-ask-ferret-ended="" role="status">
      {name} {finished ? 'has finished' : 'is stopped'}
      {THEN[answersGoTo]}
      <RouteLink
        className="font-semibold underline underline-offset-2"
        to={`${daemonHomeHref(daemon)}/ferrets/${encodeURIComponent(ferret)}/chat`}
        {...(onNavigate === undefined ? {} : { onNavigate })}
      >
        open its chat
      </RouteLink>{' '}
      and press Resume.
    </p>
  );
}
