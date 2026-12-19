import { Suspense, useMemo } from 'react';
import type { RegisteredIndicator } from '../connect/provides.ts';
import { useShell, WithoutShell } from './context.tsx';
import { identityOf, WithPluginIdentity } from './plugin-identity.tsx';
import type { ShellRuntime } from './runtime.ts';
import { ViewBoundary } from './views.tsx';

/**
 * THE TOP-CHROME INDICATORS: every plugin's small device-status controls (`ShellProvides.indicators`), side by side. Drawn in
 * the phone's title bar and in the side bar's top row; an indicator with nothing to say draws nothing, so the row takes no
 * room. Each is drawn like a device view: inside its own boundary (a throw costs only it), under `WithoutShell` and inside its
 * plugin identity, with its own `Suspense`.
 */
export function ShellIndicators() {
  const { runtime } = useShell();
  if (runtime.indicators.length === 0) return null;
  return (
    <span className="fy-indicators" data-slot="indicators">
      {runtime.indicators.map(entry => (
        <Indicator key={`${entry.plugin}.${entry.id}`} runtime={runtime} entry={entry} />
      ))}
    </span>
  );
}

function Indicator({ runtime, entry }: { readonly runtime: ShellRuntime; readonly entry: RegisteredIndicator }) {
  const identity = useMemo(() => identityOf(runtime, entry.plugin, 'device'), [runtime, entry.plugin]);
  const View = entry.view;
  return (
    <ViewBoundary title={runtime.titleOf(entry.plugin)} fallback={null}>
      <WithPluginIdentity identity={identity}>
        <WithoutShell>
          <Suspense fallback={null}>
            <View />
          </Suspense>
        </WithoutShell>
      </WithPluginIdentity>
    </ViewBoundary>
  );
}
