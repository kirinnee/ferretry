/**
 * THE DEFAULTS HOST: answers every step the manifest declares `asked: false`, with that step's OWN default, at the closing page.
 *
 * Nothing here knows what a default is. Each plugin keeps its own write: its page is mounted (never seen) and registers the save
 * its footer's Next would have run (`StepHost.commit`, contract rule 8); this host runs that save ONCE when the page says it is
 * `ready()`, and tells the flow how it ended:
 *   - `done`    the save ran (or the page had none: its defaults are live), so the step is recorded done and defaulted. The
 *               host also says whether a registered save really RAN and resolved (`wrote`): only then did this run apply
 *               anything; a page with no save, or one that called `done()` itself, wrote nothing the host knows of;
 *   - `found`   the page found its answer already set (`skip('already-set')`);
 *   - `skipped` the page is not needed here (`skip('not-needed')`, `notNeeded()`, or the plugin offers no page);
 *   - `later`   the save was refused, the page stayed silent, or its save had no answer for {@link SAVE_LIMIT_MS}: the step is left for
 *               later, with its Set up link. A save that lands after that limit still counts: the step is then said done.
 *
 * WHERE IT IS DRAWN. Into a DETACHED node (a portal into an element that is never attached, as `NextPagePrefetch` does), so a page
 * is in no document: no frame, no flash of theme or layout, no focus to steal, no style or screen reader sees it. Its own reads
 * are its own; the only write this host causes is the page's registered save, and the flow's one answer record.
 *
 * HOW MANY AT ONCE. The first step runs ALONE (the probe, `permissions` first: the one default with real authority); once it
 * has ended, at most {@link SETTLE_AT_ONCE} run together. A save that is refused (a locked machine, a failed write) stops the
 * rest: every step not yet started is left for later WITHOUT running, so the person is met by at most one refusal (and so at
 * most one passkey prompt), never one per step.
 */
import { PanelSlot } from '@ferretry/app';
import type { StepHost, StepSegmentMemory } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ONBOARDING_STEP_SLOT } from '../../../contract/index.ts';
import { STEP_SILENCE_MS } from '../../../contract/step-host.ts';
import type { FlowStep } from '../../lib/index.ts';

/** How a defaulted step ended. */
export type Settled = 'done' | 'found' | 'skipped' | 'later';

/** How many steps settle together once the first one has ended. */
const SETTLE_AT_ONCE = 3;

/** How long a save may be under way before its step is left for later: a request the machine never answers has no limit of its own. */
const SAVE_LIMIT_MS = 30_000;

interface Common {
  readonly segment: (plugin: string) => StepSegmentMemory;
  readonly remember: (plugin: string, patch: StepSegmentMemory) => void;
  /** Test seam: how long a page may stay silent before the step is left for later. */
  readonly silenceMs?: number;
}

function Runner({
  step,
  daemon,
  segment,
  remember,
  silenceMs,
  onEnd,
  onLanded,
}: Common & {
  readonly step: FlowStep;
  readonly daemon: string;
  readonly onEnd: (how: Settled, wrote: boolean) => void;
  /** The save landed after its step was left for later. */
  readonly onLanded: () => void;
}): ReactNode {
  const latest = useRef({ segment, remember, onEnd, onLanded });
  latest.current = { segment, remember, onEnd, onLanded };
  /** The save the page registered (rule 8), and the one-shot guard. */
  const commit = useRef<(() => Promise<void>) | null>(null);
  const over = useRef(false);
  /** The save had its time and no answer: the step was left for later while it was still under way. */
  const gaveUp = useRef(false);
  /** The page has said it is ready. State, not a timer: see the effect that runs the save. */
  const [ready, setReady] = useState(false);
  const end = useCallback((how: Settled, wrote = false): void => {
    if (over.current) return;
    over.current = true;
    latest.current.onEnd(how, wrote);
  }, []);
  // The page may say `ready()` in the same turn as the state its save is registered from (the Warden reads its file, sets the choice
  // and is ready; an effect then registers the save), or in the same effect pass, in either order. This effect runs only after the page
  // was drawn with that state and ITS effects have run (a child's come first), so the save is there. A timer of 0 ms did not wait for
  // the draw: it often found no save, and the step was recorded done with nothing written.
  useEffect(() => {
    if (!ready || over.current) return;
    const save = commit.current;
    if (save === null) {
      end('done');
      return;
    }
    // A save may throw before it hands back its promise: that is a refused save too.
    new Promise<void>(resolve => resolve(save())).then(
      () => (gaveUp.current ? latest.current.onLanded() : end('done', true)),
      () => end('later'),
    );
  }, [ready, end]);
  const host = useMemo<StepHost>(
    () => ({
      phase: step.phase,
      appliesTo: step.appliesTo,
      get segment() {
        return latest.current.segment(step.plugin);
      },
      remember: patch => latest.current.remember(step.plugin, patch),
      ready: () => setReady(true),
      skip: why => end(why === 'already-set' ? 'found' : 'skipped'),
      notNeeded: () => end('skipped'),
      done: () => end('done'),
      commit: save => {
        commit.current = save;
      },
      holdNext: () => undefined,
      act: () => undefined,
      busy: () => undefined,
      next: () => undefined,
      back: () => undefined,
    }),
    [step, end],
  );
  // The short limit is for a page that says nothing. Once it is ready its save is under way, and a slow save has far longer.
  useEffect(() => {
    const timer = setTimeout(
      () => {
        gaveUp.current = ready && !over.current;
        end('later');
      },
      ready ? SAVE_LIMIT_MS : (silenceMs ?? STEP_SILENCE_MS),
    );
    return () => clearTimeout(timer);
  }, [end, silenceMs, ready]);
  return <PanelSlot daemon={daemon} slot={ONBOARDING_STEP_SLOT} subject={step.key} props={{ step: host }} />;
}

export function DefaultsHost({
  steps,
  target,
  segment,
  remember,
  silenceMs,
  onSettled,
}: Common & {
  /** The steps to settle, in the order they run (the first is the probe). */
  readonly steps: readonly FlowStep[];
  /** The machine whose panel draws a page when no other carries it. */
  readonly target: string;
  /** `wrote`: a save the page registered ran and resolved (a page with no save, or one that said `done()` itself, did not write). */
  readonly onSettled: (step: FlowStep, how: Settled, wrote: boolean) => void;
}): ReactNode {
  const [offstage] = useState(() => document.createElement('div'));
  const [ended, setEnded] = useState<ReadonlySet<string>>(new Set());
  /** Set by the first refusal: the steps not yet started are then left for later without running. */
  const [refused, setRefused] = useState(false);
  const told = useRef(new Set<string>());
  const settle = useCallback(
    (step: FlowStep, how: Settled, wrote = false): void => {
      if (told.current.has(step.key)) return;
      told.current.add(step.key);
      if (how === 'later') setRefused(true);
      onSettled(step, how, wrote);
      setEnded(known => new Set(known).add(step.key));
    },
    [onSettled],
  );
  const waiting = steps.filter(step => !ended.has(step.key));
  // A step that has started stays mounted until it ends; the probe runs alone until it has ended, and a refusal starts no more.
  const started = useRef(new Set<string>());
  const live = waiting.filter(step => started.current.has(step.key));
  const notStarted = waiting.filter(step => !started.current.has(step.key));
  const room = refused ? 0 : Math.max(0, (ended.size === 0 ? 1 : SETTLE_AT_ONCE) - live.length);
  const fresh = notStarted.slice(0, room);
  for (const step of fresh) started.current.add(step.key);
  const running = [...live, ...fresh];
  useEffect(() => {
    if (!refused) return;
    for (const step of notStarted) settle(step, 'later');
  });
  return createPortal(
    running.map(step => (
      <div key={step.key} data-defaults-runner={step.key}>
        <Runner
          step={step}
          daemon={step.appliesTo.some(row => row.daemon === target) ? target : (step.appliesTo[0]?.daemon ?? target)}
          segment={segment}
          remember={remember}
          {...(silenceMs === undefined ? {} : { silenceMs })}
          onEnd={(how, wrote) => settle(step, how, wrote)}
          onLanded={() => onSettled(step, 'done', true)}
        />
      </div>
    )),
    offstage,
  );
}
