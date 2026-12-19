import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { SwitchUpgradeMarker } from '../lib/account-defaults.ts';

/**
 * The one-time switch upgrade's marker (`state/accounts/switch-upgrade.json`). It lives in `state/`, never in
 * `accounts.yaml`: a ferret that can edit the file must not be able to clear the marker and run the upgrade again.
 * A file that cannot be read counts as done, so the upgrade never runs twice on a doubt.
 */
export class StateSwitchUpgradeMarker implements SwitchUpgradeMarker {
  constructor(
    private readonly state: Pick<StatePort, 'read' | 'write'>,
    private readonly file: StateFileDef,
  ) {}

  async done(): Promise<boolean> {
    const read = await this.state.read(this.file);
    return !read.ok || read.value !== undefined;
  }

  async mark(): Promise<void> {
    await this.state.write(this.file, { format: 1, upgraded: true });
  }
}
