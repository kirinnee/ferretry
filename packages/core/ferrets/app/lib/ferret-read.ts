/**
 * Reading one ferret: `GET /v1/ferrets/:ferretId` through the half's own client, the answer parsed with the contract's
 * own schema (parse, don't validate), re-read when the daemon says a ferret changed. A panel reads it by `subject`. What this device keeps of
 * the ferret stands first; the daemon judges every act by what is true when it is pressed.
 */

import { daemonOfClient, keptFirst, sameAnswer, useAhead } from '@ferretry/app';
import { noteFerretName } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FerretsChanged, type FerretSummary, FerretSummarySchema } from '../../contract/index.ts';
import { callFailure, type LiveFerretsClient } from './client.ts';
import { displayCallsign } from './callsign.ts';

const FERRET_ROUTE = 'GET /v1/ferrets/:ferretId';

/** Why a ferret could not be read, in a sentence a person can use. */
interface FerretReadFailure {
  readonly status: number | null;
  readonly sentence: string;
}

type FerretRead =
  | { readonly kind: 'loading' }
  /** `kept`: what this device had of it, while the machine's own answer is on its way: its name and its place, never its state now. */
  | { readonly kind: 'ready'; readonly ferret: FerretSummary; readonly kept?: true }
  | { readonly kind: 'failed'; readonly failure: FerretReadFailure };

/** One read of one ferret. A 404 is a failure with its own status: the ferret is gone, or was never here. */
const readFerret = async (client: Pick<LiveFerretsClient, 'call'>, ferret: string): Promise<FerretSummary> => {
  const answer = await client.call<unknown>(FERRET_ROUTE, { params: { ferretId: ferret } });
  return FerretSummarySchema.parse(answer);
};

const failureOf = (reason: unknown): FerretReadFailure => {
  const failure = callFailure(reason);
  const status = typeof failure?.status === 'number' ? failure.status : null;
  const message = reason instanceof Error ? reason.message : String(reason);
  if (reason instanceof Error && reason.name === 'ZodError')
    return { status, sentence: 'the daemon answered with something this page cannot read' };
  return { status, sentence: message };
};

export interface UseFerret {
  readonly read: FerretRead;
  /** Reads again now; a view that just changed the ferret calls it so it never waits for the event. */
  readonly reload: () => Promise<void>;
}

/** The ferret named by `subject`, kept current: read on mount, again whenever `ferrets.changed` names it. */
export function useFerret(client: LiveFerretsClient, subject: string | undefined): UseFerret {
  const [read, setRead] = useState<FerretRead>({ kind: 'loading' });
  const load = useCallback(
    async (isCurrent: () => boolean, ahead = false): Promise<void> => {
      if (subject === undefined) return;
      const draw = (ferret: FerretSummary): void =>
        setRead(drawn =>
          drawn.kind !== 'ready' || !sameAnswer(drawn.ferret, ferret)
            ? { kind: 'ready', ferret }
            : drawn.kept === true
              ? { kind: 'ready', ferret: drawn.ferret }
              : drawn,
        );
      try {
        const ferret = await keptFirst(
          client,
          from => readFerret(from, subject),
          kept =>
            isCurrent() &&
            setRead(drawn => (drawn.kind === 'loading' ? { kind: 'ready', ferret: kept, kept: true } : drawn)),
          { ahead },
        );
        noteFerretName(daemonOfClient(client), subject, displayCallsign(ferret.name) || ferret.id);
        // Read ahead, it may be what was kept: it is drawn as that until the part is opened.
        if (isCurrent()) setRead(drawn => (ahead ? { kind: 'ready', ferret, kept: true } : drawn));
        if (isCurrent() && !ahead) draw(ferret);
      } catch (reason) {
        if (isCurrent()) setRead({ kind: 'failed', failure: failureOf(reason) });
      }
    },
    [client, subject],
  );
  const ahead = useAhead();
  useEffect(() => {
    let current = true;
    // A part made ready before it was opened stands on what it has, and asks again now.
    setRead(drawn =>
      drawn.kind === 'ready' && drawn.ferret.id === subject ? { ...drawn, kept: true } : { kind: 'loading' },
    );
    void load(() => current, ahead);
    const stop = client.subscribe?.(FerretsChanged, change => {
      if (change.ferret === subject) void load(() => current);
    });
    return () => {
      current = false;
      stop?.();
    };
  }, [client, subject, load, ahead]);
  const reload = useCallback(() => load(() => true), [load]);
  return { read, reload };
}

/**
 * {@link useFerret} for a surface that holds a person's work (an open dialog, half-typed words, a paused restart): a RE-read that
 * fails keeps the ferret as last read, so a moment without signal does not take the surface away. A ferret that is gone (404, or
 * 410 when it was deleted) is gone, and a first read that fails is a failure as ever.
 */
export function useHeldFerret(client: LiveFerretsClient, subject: string | undefined): UseFerret {
  const { read, reload } = useFerret(client, subject);
  const held = useRef<{ readonly subject: string | undefined; readonly read: FerretRead } | null>(null);
  if (read.kind === 'ready') held.current = { subject, read };
  const gone = read.kind === 'failed' && (read.failure.status === 404 || read.failure.status === 410);
  const keeps = read.kind === 'failed' && !gone && held.current?.subject === subject;
  return { read: keeps && held.current !== null ? held.current.read : read, reload };
}
