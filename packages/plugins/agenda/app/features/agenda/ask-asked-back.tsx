/**
 * WHAT HE ASKED BACK, ON TOP OF THE ITEM (the owner: "we can always say what we want to do instead"): "You asked: <his words>", then what the ferret
 * answered on the item, and the item itself unchanged under them, its question, options and tabs as they were. While the ferret has not answered the item
 * stands as one it works on, and he can still choose: his press is the answer.
 */

import type { AskedBack } from '../../lib/asked-back.ts';
import type { FerretName } from '../../lib/ferret-names.ts';
import { WorkProse } from '../../shell.ts';

export function AskAskedBack({
  asked,
  waits,
  ferret,
  names,
  docKey,
}: {
  readonly asked: AskedBack;
  /** The item waits on the ferret now (nothing answered it yet). */
  readonly waits: boolean;
  /** The ferret it is from, by its id. */
  readonly ferret: string | undefined;
  readonly names: ReadonlyMap<string, FerretName>;
  readonly docKey: string;
}) {
  const known = ferret === undefined ? undefined : names.get(ferret);
  const name = known?.callsign ?? asked.answer?.name ?? 'The ferret';
  const answer = asked.answer;
  // What the daemon said when no answer came: the last thing the ferret wrote stands in the chat, so the name is a link to it.
  const handle = known?.handle ?? answer?.name;
  const stopped = answer?.stopped === true ? `${name} is stopped and has not answered` : undefined;
  const lost =
    answer?.lost === true && stopped === undefined
      ? `No answer on the item; the last thing ${handle === undefined ? name : `:${handle}`} wrote is in the chat`
      : undefined;
  return (
    <section className="fy-ask-asked" data-ask-asked={String(asked.count)}>
      <p className="fy-ask-asked__line" data-ask-asked-you="">
        <span className="fy-ask-asked__lead">You asked:</span> {asked.words}
      </p>
      {asked.count > 1 ? (
        <p className="fy-ask-page__meta" data-ask-asked-earlier="">
          {asked.count - 1 === 1 ? '1 earlier question is' : `${String(asked.count - 1)} earlier questions are`} in
          History
        </p>
      ) : null}
      {answer === undefined ? (
        waits ? (
          <p className="fy-ask-page__meta" data-ask-asked-waits="">
            {name} has your words and answers here. Until then you can still choose below.
          </p>
        ) : null
      ) : stopped !== undefined ? (
        <p className="fy-ask-asked__line" data-ask-asked-stopped="">
          {stopped}. You can choose below, or start {name}.
        </p>
      ) : lost !== undefined ? (
        <p className="fy-ask-asked__line" data-ask-asked-lost="">
          <WorkProse docKey={`${docKey}:lost`} text={lost} />
        </p>
      ) : (
        <p className="fy-ask-asked__line" data-ask-asked-answer="">
          <span className="fy-ask-asked__lead">{name} answered:</span> {answer.words}
        </p>
      )}
    </section>
  );
}
