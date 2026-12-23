import { type CommandInsights, mergeCommandCosts } from '../../../contract/index.ts';
import { clockText } from '../time/format.ts';
import { CommandsView } from './commands-view.tsx';

/** What one machine said about the chosen period. */
type CommandRead =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly insights: CommandInsights;
      /** When these numbers were read (epoch ms, the page's clock). */
      readonly at: number;
      /** Set when a later read of this machine failed: the time of the read the numbers come from. */
      readonly staleSince?: number;
    }
  | { readonly kind: 'refused'; readonly why: string }
  | { readonly kind: 'offline' };

export interface CommandMachine {
  /** The machine's own id (its daemon id): two machines may share a name. */
  readonly id: string;
  readonly name: string;
  readonly read: CommandRead;
}

const sentence = (text: string): string => (/[.!?…]$/u.test(text) ? text : `${text}.`);

/**
 * WHAT EACH KIND OF COMMAND COST OVER A PERIOD, every machine added with the one sum (`mergeCommandCosts`). A machine that did
 * not answer is named in words and its sessions are not assumed; sessions whose commands were never read are counted aloud.
 */
export function CommandInsightsView({
  machines,
  zone = 'UTC',
}: {
  readonly machines: readonly CommandMachine[];
  readonly zone?: string;
}) {
  const ready = machines.flatMap(machine => (machine.read.kind === 'ready' ? [machine.read.insights] : []));
  const waiting = machines.filter(machine => machine.read.kind === 'loading');
  const missing = machines.flatMap(machine =>
    machine.read.kind === 'refused'
      ? [
          {
            key: machine.id,
            text: `${machine.name} did not answer: ${sentence(machine.read.why)} Its sessions are not included.`,
          },
        ]
      : machine.read.kind === 'offline'
        ? [{ key: machine.id, text: `${machine.name} is offline. Its sessions are not included.` }]
        : [],
  );
  // A machine whose later read failed keeps its old numbers and says since when: the page above says "Updated" for the sessions.
  const stale = machines.flatMap(machine =>
    machine.read.kind === 'ready' && machine.read.staleSince !== undefined
      ? [
          {
            key: machine.id,
            text: `Not updated since ${clockText(machine.read.staleSince, zone, { seconds: false, day: false })}: ${machine.name} did not answer the last read, so its commands are the ones from then.`,
          },
        ]
      : [],
  );
  const counted = ready.reduce((sum, insights) => sum + insights.sessions.counted, 0);
  const notCounted = ready.reduce((sum, insights) => sum + insights.sessions.notCounted, 0);
  return (
    <div className="cmd-ins" data-command-insights="">
      {waiting.length === 0 ? null : (
        <p className="cmd-cap" role="status">
          {ready.length === 0 ? 'Reading' : 'Still waiting for'} {waiting.map(machine => machine.name).join(', ')}…
        </p>
      )}
      {stale.map(line => (
        <p className="cmd-warn" data-command-stale="" key={line.key}>
          {line.text}
        </p>
      ))}
      {missing.map(line => (
        <p className="cmd-warn" key={line.key}>
          {line.text}
        </p>
      ))}
      {ready.length === 0 ? (
        waiting.length === 0 ? (
          <p className="cmd-cap">No machine answered, so there is nothing to show. Nothing was assumed to be zero.</p>
        ) : null
      ) : counted === 0 && notCounted > 0 ? (
        <p className="cmd-cap" data-command-counted="">
          None of the {notCounted} sessions in this period has been read for its commands yet. They are read in the
          background, newest first.
        </p>
      ) : (
        <>
          {notCounted === 0 ? null : (
            <p className="cmd-cap" data-command-counted="">
              Based on {counted} of {counted + notCounted} sessions: the commands of the others were not read.
            </p>
          )}
          <CommandsView cost={mergeCommandCosts(ready.map(insights => insights.cost))} />
        </>
      )}
    </div>
  );
}
