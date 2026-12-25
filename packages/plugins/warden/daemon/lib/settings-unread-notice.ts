import type { MachineAgendaPort } from './machine-notices.ts';

export const SETTINGS_UNREAD_REF = 'warden:settings-unread';

/**
 * While `warden.yaml` cannot be read and the Warden runs with everything off (`unreadableWardenConfig`), ONE quiet notice says so
 * on the owner's list; it clears by itself when the file reads again. The same sentence stands on the Warden's page.
 */
export class SettingsUnreadNotice {
  private raised: boolean | undefined;

  constructor(private readonly notices: MachineAgendaPort) {}

  async sync(unread: boolean): Promise<void> {
    if (unread === this.raised) return;
    // A write that fails part-way may still have landed: until it completes, what stands is unknown and both ways are retried.
    this.raised = undefined;
    if (unread) {
      await this.notices.raiseOrUpdate(
        SETTINGS_UNREAD_REF,
        {
          title: 'Warden cannot read its settings',
          subject: 'warden.yaml cannot be read, and no good earlier copy of it is kept.',
          why: 'Warden runs with every move off and spends nothing until the file is fixed: it moves, restarts and stops nobody.',
          howToResolve:
            'Run fy config check to see which line is wrong, then fix or remove it. This clears by itself once the file reads.',
          notice: true,
        },
        [SETTINGS_UNREAD_REF],
      );
    } else {
      await this.notices.resolve(SETTINGS_UNREAD_REF, 'warden.yaml can be read again.');
    }
    this.raised = unread;
  }
}
