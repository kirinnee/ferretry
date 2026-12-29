import type { KernelPorts } from '@ferretry/kernel/contract';
import { type HarnessConfig, KIRO_CONFIG, KIRO_SIGN_IN_PRESSED } from '../../contract/index.ts';

/** Why the setting could not be turned on, in words for the page. */
const WAITS_FOR_OWNER =
  'Another change of Kiro’s settings waits for your OK. Allow it or throw it away in Settings, then press again';
const NOT_WRITTEN = 'Kiro’s settings changed at the same moment. Press again';
const NOT_ALLOWED = 'This device may not turn on Kiro’s own sign-in';

export type SettingAnswer = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * `signIn` in `harness-kiro.yaml`, as a press moves it. Turning `host` on loosens what ferrets spend, so it is written inside the ONE
 * act the route opened with the person's yes. While a sign-in is under way the state file says so: whatever ends it badly (a cancel, the
 * ten minutes, a crash, a restart) puts the key back, which is the stricter side and asks nobody.
 */
export class KiroSignInSetting {
  constructor(
    private readonly kernel: Pick<KernelPorts, 'config' | 'state'>,
    private readonly config: () => HarnessConfig,
  ) {}

  get spends(): 'this-computer' | 'key' {
    return this.config().signIn === 'host' ? 'this-computer' : 'key';
  }

  /** Kiro ferrets use this computer's own sign-in from now on. All or nothing: an edit that would be held is not left lying in the file. */
  async spendThisComputer(): Promise<SettingAnswer> {
    if (this.spends === 'this-computer') return { ok: true };
    const outcome = await this.kernel.config.writeAll([{ def: KIRO_CONFIG, edit: { patch: { signIn: 'host' } } }]);
    if (outcome.kind === 'written') return { ok: true };
    if (outcome.kind === 'held') return { ok: false, reason: NOT_ALLOWED };
    if (outcome.kind === 'conflict') return { ok: false, reason: NOT_WRITTEN };
    return { ok: false, reason: outcome.reason === 'already_held' ? WAITS_FOR_OWNER : NOT_WRITTEN };
  }

  /** The same for a sign-in that only begins: remembered FIRST, so that a daemon that dies right after still takes it back. */
  async press(): Promise<SettingAnswer> {
    if (this.spends === 'this-computer') return { ok: true };
    await this.kernel.state.write(KIRO_SIGN_IN_PRESSED, { format: 1, pressed: true });
    const answer = await this.spendThisComputer();
    if (!answer.ok) await this.kernel.state.remove(KIRO_SIGN_IN_PRESSED);
    return answer;
  }

  /** The sign-in ended well: the setting stays. */
  async keep(): Promise<void> {
    await this.kernel.state.remove(KIRO_SIGN_IN_PRESSED);
  }

  /** Kiro ferrets use a key again. `false`: the file could not be written now. */
  async spendKey(): Promise<boolean> {
    // A file that moved since it was read is read again by the writer; twice is enough for anything but a file that keeps moving.
    for (let tries = 0; tries < 3 && this.spends === 'this-computer'; tries += 1)
      await this.kernel.config.write(KIRO_CONFIG, undefined, { patch: { signIn: 'api-key' } });
    return this.spends === 'key';
  }

  /** What a press turned on is taken back (nothing, when none is under way). `false`: not now, so the next start of the daemon does it. */
  async takeBack(): Promise<boolean> {
    const pressed = await this.kernel.state.read(KIRO_SIGN_IN_PRESSED);
    // A file nobody can read counts as pressed: a key is the stricter side.
    if (pressed.ok && pressed.value === undefined) return true;
    if (!(await this.spendKey())) return false;
    await this.kernel.state.remove(KIRO_SIGN_IN_PRESSED);
    return true;
  }
}
