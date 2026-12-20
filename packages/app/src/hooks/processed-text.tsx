import type { DisplaySpan, PostProcessingTarget } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useOptionalShell } from '../shell/context.tsx';
import { ExternalLink } from '../ui/external-link.tsx';
import { postProcess, processorsFor } from './post-process.ts';

const NEVER = () => () => undefined;
const ZERO = () => 0;

/** How display spans are drawn: plain text and links, never markup. A link is the app's one external link. */
export function Spans({ spans }: { readonly spans: readonly DisplaySpan[] }): ReactNode {
  return (
    <>
      {spans.map((span, index) =>
        span.kind === 'link' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: spans are a fixed ordered list, never reordered.
          <ExternalLink key={index} href={span.href}>
            {span.text}
          </ExternalLink>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: spans are a fixed ordered list, never reordered.
          <span key={index}>{span.text}</span>
        ),
      )}
    </>
  );
}

/**
 * `text` as the plugins of `daemon` that asked to post-process `target` would draw it, or `undefined` for the original.
 * The original is drawn first and at every moment a plugin has not answered: a slow or broken plugin never delays it.
 */
export function usePostProcessed(
  daemon: string | undefined,
  target: PostProcessingTarget,
  text: string,
): readonly DisplaySpan[] | undefined {
  const runtime = useOptionalShell()?.runtime;
  const hub = runtime?.loading;
  const bus = runtime?.hooks;
  const hubVersion = useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const busVersion = useSyncExternalStore(bus?.subscribe ?? NEVER, bus?.version ?? ZERO);
  const processors = useMemo(() => {
    void hubVersion;
    void busVersion;
    if (daemon === undefined || hub === undefined || bus === undefined) return [];
    return processorsFor(hub.plugins(daemon), target).filter(item => bus.available(daemon, item.plugin));
  }, [daemon, target, hub, bus, hubVersion, busVersion]);
  const key = processors.map(item => `${item.plugin}.${item.decl}`).join(',');
  const [made, setMade] = useState<{ readonly at: string; readonly spans: readonly DisplaySpan[] } | undefined>(
    undefined,
  );
  const at = `${daemon}\u0000${target}\u0000${key}\u0000${text}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` names every input; `processors` follows `key`.
  useEffect(() => {
    if (processors.length === 0 || daemon === undefined || bus === undefined) return;
    let current = true;
    void postProcess(bus, daemon, processors, text).then(spans => {
      if (current && spans !== undefined) setMade({ at, spans });
    });
    return () => {
      current = false;
    };
  }, [at]);
  return made?.at === at ? made.spans : undefined;
}

/** `children` (the original) until a plugin has made a better drawing of `text`; then that drawing. */
export function ProcessedText({
  daemon,
  target,
  text,
  children,
}: {
  readonly daemon: string | undefined;
  readonly target: PostProcessingTarget;
  readonly text: string;
  readonly children: ReactNode;
}): ReactNode {
  const spans = usePostProcessed(daemon, target, text);
  return spans === undefined ? children : <Spans spans={spans} />;
}
