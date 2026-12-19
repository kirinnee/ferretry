/**
 * A sign-in that is a first-run page's ANSWER hands its button to the page's footer (onboarding O3): the page mounts the panel
 * with an `onAct` callback (`StepHost.act`), and the idle "Sign in to <tool>" press is then the footer's primary, not a second
 * primary in the body. Without `onAct` (Settings, Add runtime) the panel draws its own button, as before.
 */
import type { StepAct } from '@ferretry/kernel/contract';
import { useEffect, useRef } from 'react';

export type ActSink = (spec: StepAct | null) => void;

/** The `onAct` a page handed in its panel props, when it is a function. */
export const actSinkOf = (props: Readonly<Record<string, unknown>>): ActSink | undefined =>
  typeof props.onAct === 'function' ? (props.onAct as ActSink) : undefined;

/**
 * Registers `spec` with the page while it is non-null and takes it back when it goes null or the panel leaves. The press and the
 * sink go through refs: a page hands a new closure on every render, and registering again for each would re-render the page that
 * registered, forever.
 */
export function useStepAct(sink: ActSink | undefined, spec: StepAct | null): void {
  const latest = useRef(spec);
  latest.current = spec;
  const sinkRef = useRef(sink);
  sinkRef.current = sink;
  const present = sink !== undefined;
  const key = spec === null ? null : [spec.label, spec.busy, spec.busyLabel, spec.disabled].join('|');
  useEffect(() => {
    if (!present || key === null) return undefined;
    const now = latest.current;
    if (now === null) return undefined;
    sinkRef.current?.({ ...now, onClick: () => latest.current?.onClick() });
    return () => sinkRef.current?.(null);
  }, [present, key]);
}
