/**
 * A WATCH THAT WAITS FOR A YES, as a Request (the Requests window, a chat, a list, the ferret's own item): what it is for, then Loops' own card
 * of the live watch with its two answers. The Agenda only hands the question over and hears that it was answered; it draws no button of its own,
 * for its answer door can neither approve nor stop a watch.
 */
import type { AskFull } from '../../../contract/index.ts';
import { ferretOf } from '../../lib/ask-answer.ts';
import { backgroundOf } from '../../lib/ask-view.ts';
import { askFormFor } from '../agenda/ask-renderers.tsx';

export function WatchRequest({
  ask,
  daemon,
  onDone,
}: {
  readonly ask: AskFull;
  readonly daemon: string;
  readonly onDone: () => void;
}) {
  const background = backgroundOf(ask.context);
  return (
    <div className="flex min-w-0 flex-col gap-3" data-watch-request={ask.id}>
      {background === undefined ? null : (
        // Plain letters: they hold a ferret's own words, and no address may hide behind a name here.
        <p className="m-0 min-w-0 whitespace-pre-line break-words text-ui" data-watch-request-for="">
          {background}
        </p>
      )}
      {askFormFor(daemon, ask, { ferret: ferretOf(ask) ?? '', ferretName: '' }, onDone).planForm}
    </div>
  );
}
