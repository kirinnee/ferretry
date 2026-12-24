import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import type { LoadedPlugin } from '../loading/daemon-loader.ts';

/**
 * THE SMALL QUESTION "does a plugin want this text": which processors declared a target. It is all a first load needs to
 * know; the asking itself (`post-process.ts`, the bus and its parsers) comes with the chunk that draws a changed text.
 */

/** The most processors one text goes through. */
export const MAX_PROCESSORS = 4;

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
