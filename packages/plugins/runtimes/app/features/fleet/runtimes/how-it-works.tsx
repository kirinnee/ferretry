/**
 * HOW THE FERRETS OF ONE RUNTIME WORK, in four plain lines: model, thinking, instructions, tools. It is the profile, never called one:
 * a person asks "which model, which instructions, which tools", not what a bag of parts is. Change opens the editor of the same
 * four things.
 */

import type { LayeredProfileView, RuntimeView } from '../../../../contract/index.ts';
import { currentDaemon, followInApp, tabHref } from '../shell/machine-route.ts';
import { howItWorks, sharedWith } from './runtimes-model.ts';

export function HowItWorks({
  runtime,
  profile,
  machineName,
}: {
  readonly runtime: RuntimeView;
  readonly profile: LayeredProfileView | undefined;
  readonly machineName: string;
}) {
  const shared = sharedWith(runtime, profile);
  return (
    <section className="flex min-w-0 flex-col gap-2" data-how-it-works="">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
        <h4 className="m-0 text-base font-semibold text-fg">How its ferrets work</h4>
        <a
          href={tabHref(currentDaemon(), machineName, 'profiles', runtime.profile)}
          onClick={followInApp}
          className="inline-flex min-h-[44px] items-center text-ui font-semibold text-accent underline"
          data-runtime-profile={runtime.profile}
        >
          Change
        </a>
      </div>
      <dl className="kt-groupcard kt-groupcard--flat m-0">
        {howItWorks(runtime).map(line => (
          <div
            className="grid min-w-0 gap-x-4 px-panel py-3 [&+&]:border-t [&+&]:border-border sm:grid-cols-[9rem_minmax(0,1fr)]"
            key={line.name}
            data-how={line.name.toLowerCase()}
          >
            <dt className="text-ui font-medium text-fg">{line.name}</dt>
            <dd className="m-0 min-w-0 text-ui text-muted [overflow-wrap:anywhere]">{line.words}</dd>
          </div>
        ))}
      </dl>
      {shared === null ? null : <p className="m-0 text-meta text-muted">{shared}</p>}
    </section>
  );
}
