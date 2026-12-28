/**
 * WHY THE CHAT IS EMPTY: the ferret could not start. Its page would otherwise say "Stopped" over nothing. The sentence is the machine's own
 * (the one the New ferret form showed to whoever pressed Start), and it names the next step where there is one. The notice adds one thing
 * nobody could know: the first message is not lost while the machine still holds it unsent, and Resume (in the header) sends it. Files that
 * came with it and could not be kept are said, never passed over.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { z } from 'zod';

const KeptSchema = z.object({ messageKept: z.literal(true), filesLost: z.literal(true).optional() });
type Kept = 'whole' | 'without-files';
const keptOf = (answer: unknown): Kept | undefined => {
  const read = KeptSchema.safeParse(answer);
  if (!read.success) return undefined;
  return read.data.filesLost === true ? 'without-files' : 'whole';
};

/** Asked once for the ferret. An older machine (no such word), a refusal or an error is a no: nothing is promised on a guess. */
const useMessageKept = (client: Pick<PluginClient, 'call'>, ferret: string): Kept | undefined => {
  const [kept, setKept] = useState<{ readonly ferret: string; readonly how: Kept | undefined }>();
  useEffect(() => {
    let live = true;
    client.call<unknown>('GET /v1/ferrets/:ferretId/start-wait', { params: { ferretId: ferret } }).then(
      answer => {
        if (live) setKept({ ferret, how: keptOf(answer) });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, ferret]);
  return kept?.ferret === ferret ? kept.how : undefined;
};

/** The machine's sentences are written to follow a colon: as a sentence of its own it begins big and ends with a stop. A path keeps its first letter. */
const sentence = (why: string): string => {
  const begun = /^[a-z]+(?:['’]s)?\s/u.test(why) ? `${why.charAt(0).toUpperCase()}${why.slice(1)}` : why;
  return /[.!?…]$/u.test(begun) ? begun : `${begun}.`;
};

export function NotStartedNotice({
  client,
  ferret,
  why,
  helper = false,
  canResume,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly ferret: string;
  readonly why?: string | undefined;
  /** A ferret started it, so its first message is not the reader's. */
  readonly helper?: boolean;
  /** Whether this connection may press Resume at all. */
  readonly canResume: boolean;
}) {
  const kept = useMessageKept(client, ferret);
  return (
    <section
      aria-label="It did not start"
      className="mx-3 my-1 min-w-0 rounded-panel border border-err-border bg-err-bg px-panel py-row-y text-ui leading-base text-err [overflow-wrap:anywhere]"
      data-not-started=""
    >
      <p className="m-0 font-semibold">It did not start.</p>
      {why === undefined ? null : <p className="m-0 mt-1">{sentence(why)}</p>}
      {kept !== undefined && canResume ? (
        <p className="m-0 mt-1" data-not-started-kept="" role="status">
          {helper ? 'Its first message' : 'Your message'}{' '}
          {kept === 'whole'
            ? 'is kept: Resume sends it.'
            : 'is kept, but its files could not be: Resume sends it without them.'}
        </p>
      ) : null}
    </section>
  );
}
