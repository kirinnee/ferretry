import type { MachineAgendaPort } from './machine-notices.ts';

export const SETTINGS_UNREAD_REF = 'warden:settings-unread';

/**
 * While `warden.yaml` cannot be read and the Warden runs with everything off (`unreadableWardenConfig`), ONE quiet notice says so
 * on the owner's list; it clears by itself when the file reads again. The same sentence stands on the Warden's page.
 *
 * It is raised from the SECOND look in a row that cannot read the file: a file being written or a busy disk at boot is one bad
 * look, the next look (the kernel reloads the file when it moves) reads it, and nothing is ever said for that moment.
 */
export class SettingsUnreadNotice {
  private raised: boolean | undefined;
  private seenBad = false;

  constructor(private readonly notices: MachineAgendaPort) {}

  async sync(unread: boolean): Promise<void> {
    if (!unread) this.seenBad = false;
    else if (!this.seenBad) {
      this.seenBad = true;
      if (this.raised !== true) return;
    }
    if (unread === this.raised) return;
    // A write that fails part-way may still have landed: until it completes, what stands is unknown and both ways are retried.
    this.raised = undefined;
    if (unread) {
      await this.notices.raiseOrUpdate(
        SETTINGS_UNREAD_REF,
        {
          title: 'Warden cannot read its settings',
          subject: 'warden.yaml cannot be read, and no good earlier copy of it is kept.',
          why: 'Until the file is fixed, the Warden moves, restarts, stops and nudges no ferret, answers no prompt and starts no paid check. It still watches and tells the leads.',
          howToResolve:
            'Open Settings › Files: it shows the line that is wrong. Fix or remove it. This clears by itself once the file reads.',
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
