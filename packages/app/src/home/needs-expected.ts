/**
 * WHO SHOULD SPEAK IN "NEEDS YOU". Every panel placed in `home.needs` says how many lines it drew (`useNeeds`), but only once it is
 * drawn: before that (the computer has not answered, the panel's code still loads) and when it cannot be drawn (it threw, its half
 * did not start, this app cannot run it) it is silent. The page knows its own places, so it says "still checking" or "could not
 * check" for them. A plugin that is off, missing or without a built half here has nothing to say and is not waited for.
 */
import { useCallback, useMemo, useState } from 'react';
import { useRuntimeVersion, useShell } from '../shell/context.tsx';
import type { ShellRuntime } from '../shell/runtime.ts';
import { useSlotPanels } from '../shell/views.tsx';
import { HOME_SLOTS } from './home-slots.ts';
import type { NeedsAnswer } from './needs-board.tsx';

/** What the page knows of one placed panel before (or without) its own word; `null`: nobody waits for it. */
function standingAnswer(runtime: ShellRuntime, daemon: string, plugin: string, panel: string): NeedsAnswer | null {
  const standing = runtime.standing(daemon, plugin);
  const failed = { failed: runtime.titleOf(plugin) };
  if (standing.state === 'blocked') {
    if (standing.reason === 'unread') return undefined;
    return standing.reason === 'off' || standing.reason === 'missing' ? null : failed;
  }
  if (runtime.uiHidden(daemon, plugin)) return null;
  const half = runtime.half(daemon, plugin);
  if (half?.kind === 'failed') return failed;
  return half?.kind === 'built' && half.panels[panel] !== undefined ? undefined : null;
}

export function useExpectedNeeds(daemon: string): {
  readonly expected: ReadonlyMap<string, NeedsAnswer>;
  /** For the slot: a panel stopped working, so its silence is a failure and not a wait. */
  readonly onPanelFailed: (panel: string) => void;
} {
  const { runtime } = useShell();
  const version = useRuntimeVersion(runtime);
  const panels = useSlotPanels(HOME_SLOTS.needs, daemon);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  // The slot tells it again at every drawing. A name that is held already changes nothing: a new set each time drew the page without end, and the
  // browser then stopped whichever view asked next ("Ferrets stopped working on this screen", with a neighbour closed).
  const onPanelFailed = useCallback(
    (panel: string) => setBroken(held => (held.has(panel) ? held : new Set([...held, panel]))),
    [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` moves when the runtime's own answers do.
  const expected = useMemo(() => {
    const said = new Map<string, NeedsAnswer>();
    for (const panel of panels) {
      // A plugin the computer served runs in its own frame and cannot count itself here.
      if (panel.walled === true) continue;
      const id = `${panel.plugin}.${panel.id}`;
      const answer = standingAnswer(runtime, daemon, panel.plugin, panel.id);
      if (answer === null) continue;
      said.set(id, answer === undefined && broken.has(id) ? { failed: runtime.titleOf(panel.plugin) } : answer);
    }
    return said;
  }, [runtime, version, daemon, panels, broken]);
  return { expected, onPanelFailed };
}
