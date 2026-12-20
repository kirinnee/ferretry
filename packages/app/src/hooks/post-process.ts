import type { DisplaySpan, PostProcessingTarget } from '@ferretry/kernel/manifest';
import type { LoadedPlugin } from '../loading/daemon-loader.ts';
import { HOOK_LIMIT_MS, type HookBus } from './bus.ts';

/** All the plugins on one text together get this long; past it the original is drawn. One batched trip is about 2 ms. */
const POST_PROCESS_BUDGET_MS = 400;
/** The most processors one text goes through, and the longest text a plugin is asked about. */
export const MAX_PROCESSORS = 4;
export const MAX_TEXT_FOR_PLUGIN = 20_000;

export interface Processor {
  readonly plugin: string;
  readonly decl: string;
}

/** The processors that declared `target` on this daemon, in their declared order, then plugin, then id. */
export function processorsFor(plugins: readonly LoadedPlugin[], target: PostProcessingTarget): readonly Processor[] {
  return plugins
    .flatMap(plugin => {
      const { described, resolution, entry } = plugin;
      if (resolution.kind !== 'fetched' || described === undefined || 'failed' in described) return [];
      return (described.hooks?.postProcessing ?? [])
        .filter(decl => decl.on === target)
        .map(decl => ({ plugin: entry.id, decl: decl.id, order: decl.order ?? 0 }));
    })
    .sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin) || a.decl.localeCompare(b.decl))
    .slice(0, MAX_PROCESSORS)
    .map(({ plugin, decl }) => ({ plugin, decl }));
}

const sameSpans = (a: readonly DisplaySpan[], b: readonly DisplaySpan[]): boolean =>
  a.length === b.length &&
  a.every((span, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      span.kind === other.kind &&
      span.text === other.text &&
      (span.kind !== 'link' || (other.kind === 'link' && span.href === other.href))
    );
  });

export const plainTextOf = (spans: readonly DisplaySpan[]): string => spans.map(span => span.text).join('');

/**
 * The display spans `text` becomes, or `undefined` to draw it as it was. Processors run in order, each given the plain text
 * of what the one before made; a processor that is slow, absent, resting or answers badly is skipped, and the last good
 * result stands. The stored text is never touched: this is only how it is drawn.
 */
export async function postProcess(
  bus: HookBus,
  daemon: string,
  processors: readonly Processor[],
  text: string,
  now: () => number = Date.now,
  budgetMs: number = POST_PROCESS_BUDGET_MS,
): Promise<readonly DisplaySpan[] | undefined> {
  return (await postProcessBy(bus, daemon, processors, text, now, budgetMs))?.spans;
}

/** What a text became and WHICH plugins made it so (each once, in the order they ran): the app names them beside the text. */
export interface Processed {
  readonly spans: readonly DisplaySpan[];
  readonly by: readonly string[];
}

/** {@link postProcess}, also saying which plugins answered. */
export async function postProcessBy(
  bus: HookBus,
  daemon: string,
  processors: readonly Processor[],
  text: string,
  now: () => number = Date.now,
  budgetMs: number = POST_PROCESS_BUDGET_MS,
): Promise<Processed | undefined> {
  if (text === '' || text.length > MAX_TEXT_FOR_PLUGIN) return undefined;
  const until = now() + budgetMs;
  let spans: readonly DisplaySpan[] | undefined;
  const by: string[] = [];
  for (const processor of processors) {
    const left = until - now();
    if (left <= 0) break;
    // The bus already answers `undefined` for a plugin that fails; a throw from anywhere else is the same answer.
    const made = await bus
      .postProcess(
        daemon,
        processor.plugin,
        processor.decl,
        spans === undefined ? text : plainTextOf(spans),
        // One silent plugin may not eat the whole batch: each ask has its own limit inside what is left.
        Math.min(left, HOOK_LIMIT_MS),
      )
      .catch(() => undefined);
    // A plugin is named only if it really changed what it was given (the same words back is no change at all).
    if (made !== undefined && !sameSpans(spans ?? [{ kind: 'text', text }], made)) {
      spans = made;
      if (!by.includes(processor.plugin)) by.push(processor.plugin);
    }
  }
  return spans === undefined ? undefined : { spans, by };
}
