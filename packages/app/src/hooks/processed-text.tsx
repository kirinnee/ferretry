import type { DisplaySpan, PostProcessingTarget } from '@ferretry/kernel/manifest';
import {
  type ClipboardEvent,
  type ReactNode,
  type RefCallback,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useOptionalShell } from '../shell/context.tsx';
import { ExternalLink } from '../ui/external-link.tsx';
import { type Processed, postProcessBy, processorsFor } from './post-process.ts';

const NEVER = () => () => undefined;
const ZERO = () => 0;

/** The host a link really goes to, as the browser will read it, when the words of the link do not already show it. */
const hiddenHost = (span: Extract<DisplaySpan, { kind: 'link' }>): string | undefined => {
  try {
    const { host } = new URL(span.href);
    return wordsShowHost(span.text, host) ? undefined : host;
  } catch {
    return undefined;
  }
};

/**
 * Whether the words of a link ARE its host: exactly the host, or an address (with or without `https://`) whose host is that
 * same host and that carries no user name or password. Words that merely MENTION the host (`github.com/login?to=evil.io`)
 * show nothing of where the link goes, so the real host is written beside them.
 */
export function wordsShowHost(words: string, host: string): boolean {
  // Only plain ASCII words can be the host: a look-alike letter (a Cyrillic "а") reads as the host but is another one, and
  // its address spells the same punycode host, so the real host must stay in sight.
  for (const char of words) if ((char.codePointAt(0) as number) > 0x7f) return false;
  const text = words.trim().toLowerCase();
  const want = host.toLowerCase();
  if (text === want) return true;
  if (text === '' || /\s/u.test(text)) return false;
  for (const candidate of [text, `https://${text}`]) {
    try {
      const url = new URL(candidate);
      if (url.host.toLowerCase() === want && url.username === '' && url.password === '') return true;
    } catch {
      /* Not an address on its own: try the other spelling. */
    }
  }
  return false;
}

/**
 * How display spans are drawn: plain text and links, never markup. A link is the app's one external link (a real anchor
 * that opens in a new tab with rel="noopener noreferrer"), drawn as a text link and never as an app button, and its real
 * host is written beside it whenever the words of the link do not already show it, so where it goes is visible before it
 * is opened.
 */
export function Spans({ spans }: { readonly spans: readonly DisplaySpan[] }): ReactNode {
  return (
    <>
      {spans.map((span, index) =>
        span.kind === 'link' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: spans are a fixed ordered list, never reordered.
          <span key={index} data-plugin-link="">
            <ExternalLink href={span.href}>{span.text}</ExternalLink>
            {hiddenHost(span) === undefined ? null : (
              <span className="text-muted" data-plugin-link-host="">{` (${hiddenHost(span)})`}</span>
            )}
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: spans are a fixed ordered list, never reordered.
          <span key={index}>{span.text}</span>
        ),
      )}
    </>
  );
}

/** The processors of `daemon` that asked for `target` and whose frame is live now; none while `skip` or without a shell. */
function useProcessors(daemon: string | undefined, target: PostProcessingTarget, skip: boolean) {
  const runtime = useOptionalShell()?.runtime;
  const hub = runtime?.loading;
  const bus = runtime?.hooks;
  const hubVersion = useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const busVersion = useSyncExternalStore(bus?.subscribe ?? NEVER, bus?.version ?? ZERO);
  const processors = useMemo(() => {
    void hubVersion;
    void busVersion;
    if (skip || daemon === undefined || hub === undefined || bus === undefined) return [];
    return processorsFor(hub.plugins(daemon), target).filter(item => bus.available(daemon, item.plugin));
  }, [daemon, target, skip, hub, bus, hubVersion, busVersion]);
  return { processors, bus };
}

/** Whether any plugin of `daemon` would be asked about `target` right now: what a surface reads to know it must lay its text out for a processor. */
export function useHasProcessors(daemon: string | undefined, target: PostProcessingTarget): boolean {
  return useProcessors(daemon, target, false).processors.length > 0;
}

/**
 * `false` until the element this ref is on has been on screen once, then `true` for good: a row nobody has scrolled to is never
 * sent to a plugin, and one scrolled past keeps what it was given (no change of height behind the reader). `active` false asks
 * nothing and observes nothing. Without an `IntersectionObserver` (a test) every row counts as seen.
 */
export function useSeenOnScreen(active: boolean): readonly [RefCallback<HTMLElement>, boolean] {
  const [seen, setSeen] = useState(false);
  const watching = useRef<IntersectionObserver | undefined>(undefined);
  const ref = useCallback<RefCallback<HTMLElement>>(
    element => {
      watching.current?.disconnect();
      watching.current = undefined;
      if (element === null || !active) return;
      if (typeof IntersectionObserver === 'undefined') {
        setSeen(true);
        return;
      }
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      });
      observer.observe(element);
      watching.current = observer;
    },
    [active],
  );
  return [ref, seen];
}

/**
 * `text` as the plugins of `daemon` that asked to post-process `target` would draw it, and which plugins made it so, or
 * `undefined` for the original. The original is drawn first and at every moment a plugin has not answered: a slow or broken
 * plugin never delays it.
 */
function usePostProcessedBy(
  daemon: string | undefined,
  target: PostProcessingTarget,
  text: string,
  skip = false,
): Processed | undefined {
  const { processors, bus } = useProcessors(daemon, target, skip);
  const key = processors.map(item => `${item.plugin}.${item.decl}`).join(',');
  const [made, setMade] = useState<{ readonly at: string; readonly made: Processed } | undefined>(undefined);
  const at = `${daemon}\u0000${target}\u0000${key}\u0000${text}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` names every input; `processors` follows `key`.
  useEffect(() => {
    if (processors.length === 0 || daemon === undefined || bus === undefined) return;
    let current = true;
    void postProcessBy(bus, daemon, processors, text).then(result => {
      if (current && result !== undefined) setMade({ at, made: result });
    });
    return () => {
      current = false;
    };
  }, [at]);
  return made?.at === at ? made.made : undefined;
}

/** {@link usePostProcessedBy}, as its spans alone. */
export function usePostProcessed(
  daemon: string | undefined,
  target: PostProcessingTarget,
  text: string,
  skip = false,
): readonly DisplaySpan[] | undefined {
  return usePostProcessedBy(daemon, target, text, skip)?.spans;
}

/**
 * `children` (the original) until a plugin has made a better drawing of `text`; then that drawing. The ORIGINAL is what is
 * stored, copied and approved: a copy made while the drawing is shown (Copy, or a selection of it copied natively) puts the
 * original `text` on the clipboard, and `approval` text (what a person is asked to approve) is never sent to a processor
 * at all, so it is always drawn exactly as it is.
 */
export function ProcessedText({
  daemon,
  target,
  text,
  approval = false,
  onChanged,
  children,
}: {
  readonly daemon: string | undefined;
  readonly target: PostProcessingTarget;
  readonly text: string;
  readonly approval?: boolean;
  /**
   * Which plugins changed this text now (`undefined`: none). When a surface gives this it draws the ONE mark for all its texts
   * itself (a message holds many runs); without it the text carries its own mark beside it.
   */
  readonly onChanged?: (by: readonly string[] | undefined) => void;
  readonly children: ReactNode;
}): ReactNode {
  const processed = usePostProcessedBy(daemon, target, text, approval);
  const box = useRef<HTMLSpanElement | null>(null);
  const by = processed?.by;
  const key = by?.join('\u0000');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` names `by`; the callback is the surface's own and need not be stable.
  useEffect(() => {
    onChanged?.(by);
    return () => onChanged?.(undefined);
  }, [key]);
  if (processed === undefined) return children;
  const { spans } = processed;
  const copyOriginal = (event: ClipboardEvent<HTMLSpanElement>): void => {
    const selection = window.getSelection();
    const root = box.current;
    // Only a selection wholly inside this drawing is replaced; a selection that runs on into other text copies as it is.
    if (
      selection === null ||
      root === null ||
      !root.contains(selection.anchorNode) ||
      !root.contains(selection.focusNode)
    )
      return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  };
  return (
    <span ref={box} data-plugin-processed={processed.by.join(' ')} onCopy={copyOriginal}>
      <Spans spans={spans} />
      {/* The app's own mark, never the plugin's words: a text a plugin changed says so, and which plugin did. */}
      {onChanged === undefined ? (
        <span
          className="ml-1 select-none text-meta text-muted"
          data-plugin-mark=""
          title={`Shown by plugin ${processed.by.join(', ')}. The original is what is saved and copied.`}
        >
          {`(${processed.by.join(', ')})`}
        </span>
      ) : null}
    </span>
  );
}
