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
  // In the order of time: You asked / <name> answered, each answer under the question it was written for; the newest three pairs stand open, the rest are in History.
  const pairs = [
    ...[...(asked.earlier ?? [])]
      .reverse()
      .map(each => ({ words: each.words, answer: each.answer as AnswerLike | undefined })),
    { words: asked.words, answer: undefined as AnswerLike | undefined },
  ];
  const shown = pairs.slice(-OPEN_PAIRS);
  const hidden = pairs.length - shown.length;
  const newestOpen = answer === undefined && !stopped && !lost;
  const answeredBefore = pairs.slice(0, -1).some(each => each.answer !== undefined);
  return (
    <section className="fy-ask-asked" data-ask-asked={String(asked.count)}>
      {hidden > 0 ? (
        <p className="fy-ask-page__meta" data-ask-asked-earlier="">
          {hidden === 1 ? '1 earlier question is' : `${String(hidden)} earlier questions are`} in History
        </p>
      ) : null}
      {shown.map((pair, place) => {
        const last = place === shown.length - 1;
        const said = last ? undefined : pair.answer;
        return (
          <div className="fy-ask-asked__pair" key={`${String(hidden + place)}:${pair.words}`}>
            <p className="fy-ask-asked__line" data-ask-asked-you="">
              <span className="fy-ask-asked__lead">You asked:</span> {pair.words}
            </p>
            {said === undefined ? null : (
              <p className="fy-ask-asked__line" data-ask-asked-answer="">
                {said.wrote === true ? (
                  said.words
                ) : (
                  <>
                    <span className="fy-ask-asked__lead">{said.name ?? name} answered:</span> {said.words}
                  </>
                )}
              </p>
            )}
          </div>
        );
      })}
      {answer === undefined ? (
        waits || newestOpen ? (
          <p className="fy-ask-page__meta" data-ask-asked-waits="">
            {answeredBefore
              ? `${name} has your ${ordinal(pairs.length)} question. Until then you can still choose below.`
              : `${name} has your words and answers here. Until then you can still choose below.`}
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
          {answer.wrote === true ? (
            answer.words
          ) : (
            <>
              <span className="fy-ask-asked__lead">{name} answered:</span> {answer.words}
            </>
          )}
        </p>
      )}
    </section>
  );
}

/** How many pairs of a question and its answer stand open: the newest. */
const OPEN_PAIRS = 3;

interface AnswerLike {
  readonly name?: string | undefined;
  readonly wrote?: true | undefined;
  readonly words: string;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ordinal = (n: number): string => ORDINALS[n - 1] ?? `${String(n)}th`;
