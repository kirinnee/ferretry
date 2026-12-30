/**
 * THE LIVE READ BEHIND BOTH CARDS (a React hook). Reads when it mounts, again when Ferrets says this ferret changed (every
 * recorded prompt says so), on a 2 s beat while the ferret is stopped for input (a card must follow the pane quickly) and a
 * slow beat otherwise. While the feed is live and nothing stirs, the beat reads every 15 s with a card on show and once a
 * minute without (`restGate`); a hidden page reads nothing until it is shown. `refresh` re-reads at once: an answered card
 * asks for it. A read that fails is "stopped on nothing", so a flaky connection never leaves a stale card up for long.
 */

import { restGate, useDocumentVisible } from '@ferretry/app';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import type { ClaudeCodeClient } from '../lib/client.ts';
import {
  NOT_STOPPED,
  POLL_IDLE_MS,
  POLL_STOPPED_MS,
  readStoppedOn,
  STOPPED_NET_MS,
  type StoppedOn,
} from '../lib/prompt-read.ts';

/** The name the cards call the ferret, until the ferret's own is known. */
const FALLBACK_AGENT_NAME = 'The ferret';

const NameRead = z.looseObject({ name: z.string().min(1), machine: z.string().optional() });

export function useStoppedOn(
  client: ClaudeCodeClient,
  ferret: string | undefined,
): { readonly stoppedOn: StoppedOn; readonly agentName: string; readonly refresh: () => void } {
  const [stoppedOn, setStoppedOn] = useState<StoppedOn>(NOT_STOPPED);
  const [agentName, setAgentName] = useState(FALLBACK_AGENT_NAME);
  const live = useRef(true);
  const reading = useRef(0);
  /** Known to run on this computer: another computer's news reaches this daemon by its own road, so the short beat stays. */
  const here = useRef(false);
  const visible = useDocumentVisible();
  const rest = useMemo(() => restGate(client.feed), [client]);

  const read = useCallback(async (): Promise<void> => {
    if (ferret === undefined) return;
    const turn = ++reading.current;
    const found = await readStoppedOn(client, ferret);
    // `NOT_STOPPED` itself is what a read that failed answers: it proves nothing, so the beat keeps its pace.
    rest.answered(found !== NOT_STOPPED);
    // An older read that lands after a newer one never wins; one that lands after the panel left does nothing.
    if (live.current && turn === reading.current) setStoppedOn(found);
  }, [client, ferret, rest]);
  const stirred = useCallback((): void => {
    rest.stir();
    void read();
  }, [read, rest]);

  useEffect(() => {
    live.current = true;
    here.current = false;
    if (ferret === undefined) return;
    void read();
    client.call('GET /v1/ferrets/:ferretId', { params: { ferretId: ferret } }).then(
      answer => {
        const named = NameRead.safeParse(answer);
        if (!live.current || !named.success) return;
        here.current = named.data.machine === undefined;
        setAgentName(named.data.name);
      },
      () => undefined,
    );
    const cancel = client.subscribe(FerretsChanged, payload => {
      if (payload.ferret === ferret) stirred();
    });
    // A feed that was away does not repeat what it missed.
    const recovered = client.feed?.subscribeLive(on => {
      if (on) stirred();
    });
    return () => {
      live.current = false;
      cancel();
      recovered?.();
    };
  }, [client, ferret, read, stirred]);

  const waitingForInput = stoppedOn.needsInput;
  useEffect(() => {
    if (ferret === undefined || !visible) return;
    const beat = (): void => {
      if (!here.current || rest.due(waitingForInput ? STOPPED_NET_MS : undefined)) void read();
    };
    const timer = setInterval(beat, waitingForInput ? POLL_STOPPED_MS : POLL_IDLE_MS);
    return () => clearInterval(timer);
  }, [ferret, read, rest, visible, waitingForInput]);

  // Shown again: whatever was asked meanwhile is read at once.
  const shownBefore = useRef(visible);
  useEffect(() => {
    if (visible && !shownBefore.current) stirred();
    shownBefore.current = visible;
  }, [stirred, visible]);

  return { stoppedOn, agentName, refresh: stirred };
}
