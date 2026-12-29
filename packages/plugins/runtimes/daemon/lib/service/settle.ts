/**
 * What a launch file is told before it starts a tool: the home stands as the login's store asks for it now, it was written anew, or
 * nothing is started. A ferret's home is settled at each start by the same words; this is the same for a run by hand.
 */
import { unclearSentence } from '@ferretry/plugin-logins/contract';
import type { RuntimeSettled } from '../../../contract/index.ts';
import type { FleetManifest } from '../manifest.ts';
import type { FleetModelApplyPlan, FleetProvisioner } from '../provisioning.ts';
import type { OpenWindows, WindowsAt } from './windows.ts';

export interface SettleSeams {
  readonly homeStanding?: FleetProvisioner['homeStanding'];
  /** Absent: no window is known of. */
  readonly windows?: Pick<OpenWindows, 'settled'>;
  readonly publish: () => Promise<void>;
}

interface Settling {
  readonly name: string;
  readonly login: string;
  readonly plan: FleetModelApplyPlan;
  readonly published: FleetManifest | undefined;
}

/** What of the profile counts beside the login, as the published row says it: the flags of the launch file follow it. */
const besideOf = (manifest: Pick<FleetManifest, 'accounts'> | undefined, id: string): string => {
  const beside = manifest?.accounts.find(account => account.id === id)?.beside;
  return JSON.stringify([beside?.address, beside?.leftOut]);
};

/** Why the home may not be written now, each with a way out that is true. */
export function windowSentence(name: string, at: WindowsAt): string | undefined {
  switch (at.now) {
    case 'none':
      return undefined;
    case 'open':
      return `Another window of "${name}" is still open (${at.found}), and where it goes may not change under it. Close it, then start this one again.`;
    case 'hidden':
      return `Ferretry cannot see whether an open window (${at.found}) belongs to "${name}". Close it, or start "${name}" from Ferretry instead.`;
    case 'starting':
      return `Another start of "${name}" is under way. Try again in a moment.`;
    case 'unknown':
      return `Ferretry cannot see whether another window of "${name}" is open. Start it from Ferretry instead.`;
  }
}

export async function settleOutcome(
  { name, login, plan, published }: Settling,
  { homeStanding, windows, publish }: SettleSeams,
): Promise<RuntimeSettled> {
  const refused = (reason: string): RuntimeSettled => ({ outcome: 'refused', reason });
  const id = plan.manifest.runtimes.find(row => row.name === name)?.id;
  const row = plan.manifest.accounts.find(account => account.id === id);
  if (row === undefined) return refused(`"${name}" is not on this computer any more.`);
  const { lines, marked } = (await homeStanding?.(plan, row.home)) ?? { lines: 'stand', marked: false };
  if (lines === 'doubt') return refused(unclearSentence(login));
  if (lines === 'unread')
    return refused(
      `The settings file of "${name}" is a link, too large or no whole document, so Ferretry cannot settle it. Start it from Ferretry instead.`,
    );
  if (lines === 'move') {
    const at = await windows?.settled({ harness: row.kind, home: row.home, wrapper: row.wrapper });
    const why = at === undefined ? undefined : windowSentence(name, at);
    if (why !== undefined) return refused(why);
  } else if (!marked && besideOf(plan.manifest, row.id) === besideOf(published, row.id)) return { outcome: 'settled' };
  await publish();
  return { outcome: 'changed' };
}
