import type { ConfigAccessJudgement, ConfigAccessVerdict } from '@ferretry/kernel/contract';
import { epochMs, type Instant } from '@ferretry/std';
import type { StepUpSubject } from '../../../contract/index.ts';

/** The file a plugin switch writes; nothing in it changes what runs until the daemon restarts. */
const PLUGINS_FILE = 'plugins.yaml';

/** How long after the passkey of a switch the restart that belongs to it needs none of its own. */
export const RESTART_FOLLOWS_MS = 5 * 60_000;

const keyOf = (subject: StepUpSubject): string => JSON.stringify([subject.deviceId, subject.appSession]);

/**
 * THE RESTART THAT BELONGS TO A PLUGIN SWITCH. The person proves a passkey for the switch and then presses "Restart now",
 * which only puts that switch into effect: one restart, by the same copy of the app, within {@link RESTART_FOLLOWS_MS},
 * rides on the switch's passkey. Nothing else ever does.
 *
 * Noted only where Gate TOOK a proof for a loosening of `plugins.yaml` (the switch, or the Confirm of what waits in it),
 * never for a write that asked none. Used up by the first restart, and forgotten when the daemon stops. A device that was
 * locked or revoked since is refused by admission before anything here is asked.
 */
export class RestartFollowUps {
  readonly #until = new Map<string, number>();

  constructor(private readonly now: () => Instant) {}

  /** Gate's verdict on a config act, noting the passkey it took (or will take, when the writer claims) for the switch. */
  following(
    input: Pick<ConfigAccessJudgement, 'path' | 'act'>,
    verdict: ConfigAccessVerdict,
    subject: StepUpSubject | undefined,
  ): ConfigAccessVerdict {
    if (input.path !== PLUGINS_FILE || subject === undefined || !verdict.allowed) return verdict;
    // A governed device's confirm is allowed only after its proof was claimed; the machine itself has no subject.
    if (input.act === 'confirm') this.#note(subject);
    const claim = verdict.claimLoosening;
    if (claim === undefined) return verdict;
    return {
      ...verdict,
      claimLoosening: () => {
        const taken = claim();
        if (taken) this.#note(subject);
        return taken;
      },
    };
  }

  /** Takes the one restart, if there is one. No await between the look and the taking: two requests never share it. */
  claim(subject: StepUpSubject | undefined): boolean {
    if (subject === undefined) return false;
    const key = keyOf(subject);
    const until = this.#until.get(key);
    this.#until.delete(key);
    return until !== undefined && epochMs(this.now()) < until;
  }

  #note(subject: StepUpSubject): void {
    const now = epochMs(this.now());
    for (const [key, until] of this.#until) if (until <= now) this.#until.delete(key);
    this.#until.set(keyOf(subject), now + RESTART_FOLLOWS_MS);
  }
}
