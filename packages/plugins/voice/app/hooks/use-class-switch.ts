/**
 * THE CLASS OF A VOICE-MODE CALL'S MACHINE STREAM, AND THE ONE STEP DOWN IT MAY TAKE (`lib/voice-mode/link-switch.ts` has the
 * policy). A class change reopens the stream and makes the reply sound like another voice, so the stream opens in its
 * class and stays there. Only a link that has failed to carry it for a sustained time decides a step down to class A,
 * once, and never back up.
 *
 * The timer's boundary is a sample of the link and only counts when the stream is READY (it has told its state) and nothing is
 * active (no turn, no reading, no live line): a sample taken at any other time breaks the wait, so two bad samples a minute
 * apart across a busy turn are not a sustained failure. It only DECIDES. The stream is closed and reopened once the machine has looked at every unit sent by then and no
 * line of its voice is playing or waiting (the reading, the live lines, a turn in flight), because ending a stream drops audio the
 * machine has not reached and cuts a line mid-word: NEVER MID-REPLY. That wait is bounded by `switchWaitMs`; past it the switch is
 * given up (never the audio) and the wait for a sustained failure starts over.
 */
import { useEffect, useRef, useState } from 'react';
import type { LinkClass } from '../../contract/index.ts';
import { type ClassSwitchSource, createLinkSwitch } from '../lib/voice-mode/link-switch.ts';

interface ClassSwitchInput {
  readonly classSwitch: ClassSwitchSource;
  /** How long a decided switch waits for the machine to drain before it is given up (a suite shortens it). */
  readonly switchWaitMs: number;
  /** The open stream's count of uplink units sent, when there is one. */
  readonly unitsSent: () => number;
  /** How many of the stream's units the machine says it has looked at. */
  readonly scanned: number | undefined;
  /** The machine's voice is sounding (the reading or the live lines). */
  readonly machineVoice: boolean;
  /** A turn of the person's is open on the machine. */
  readonly inFlight: boolean;
  /** The open stream has told its state (a healthy snapshot, not a reconnect): until then no boundary counts. */
  readonly ready: boolean;
  /** The ferret's own turn is working (the chat's live reading): the clean stream is never closed during it. */
  readonly ferretWorking: boolean;
}

export function useClassSwitch(input: ClassSwitchInput) {
  const { classSwitch, switchWaitMs, unitsSent, scanned, machineVoice, inFlight, ready, ferretWorking } = input;
  const [streamClass, setStreamClass] = useState<LinkClass>(classSwitch.start);
  /** A step down the boundary decided on, waiting for the units already sent to be looked at. */
  const [pending, setPending] = useState<{ readonly to: LinkClass; readonly owed: number } | null>(null);
  /** Counts the switches that gave up waiting, so the switcher forgets them and asks again. */
  const [epoch, setEpoch] = useState(0);
  /** The call stepped down: the Talk button says so for the rest of it. */
  const [steppedDown, setSteppedDown] = useState(false);
  /** What the open stream last told the boundary: a turn in flight and the backlog trigger. */
  const classNow = useRef({ inFlight: false, backlogged: false });
  const sentNow = useRef(unitsSent);
  sentNow.current = unitsSent;
  /** What the boundary samples: the stream is ready, and the machine's voice or a turn is active. */
  const sample = useRef({ ready, busy: false });
  sample.current = { ready, busy: machineVoice || inFlight || ferretWorking };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `epoch` only restarts the switcher, so it forgets a switch that was given up.
  useEffect(() => {
    const switcher = createLinkSwitch(streamClass, classSwitch.downAfterMs, classSwitch.everyMs);
    const timer = setInterval(() => {
      const decision = switcher.boundary(Date.now(), {
        reading: classSwitch.place(),
        ready: sample.current.ready,
        busy: sample.current.busy || classNow.current.inFlight,
        backlogged: classNow.current.backlogged,
      });
      if (decision.kind === 'switch') setPending({ to: decision.to, owed: sentNow.current() });
    }, classSwitch.everyMs);
    return () => clearInterval(timer);
  }, [streamClass, epoch, classSwitch]);

  const drained =
    pending !== null &&
    (pending.owed === 0 || (scanned !== undefined && scanned >= pending.owed)) &&
    !machineVoice &&
    !inFlight &&
    !ferretWorking;
  useEffect(() => {
    if (pending === null || !drained) return;
    setStreamClass(pending.to);
    setSteppedDown(true);
    setPending(null);
  }, [pending, drained]);

  const waiting = pending !== null;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setPending(null);
      setEpoch(each => each + 1);
    }, switchWaitMs);
    return () => clearTimeout(timer);
  }, [waiting, switchWaitMs]);

  return { streamClass, steppedDown, classNow };
}
