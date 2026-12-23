/**
 * Would a LOGIN shell of this user find ANOTHER `fy` than the one a ferret's own shell finds?
 *
 * Codex runs a ferret's command in a login shell unless the model passes `login: false`, and a person's profile may put a
 * folder first in PATH. On a computer that keeps another version's `fy` in such a folder, `fy signal done` went to THAT
 * version's daemon ("unauthorized") and the lead waited for ever. The cure is Codex's `allow_login_shell = false`, which also
 * drops every variable only a login profile sets, so it is applied only where this probe PROVED the login shell finds another
 * `fy`: one short question to the user's own passwd shell (Codex 0.170.0 takes that shell, not `$SHELL`), asked at most once
 * per daemon start and account, with a time limit, never per command. A probe that fails, is refused or runs out of time
 * answers `false`, and so does a profile that finds the same `fy`: nothing changes.
 */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';

/** How long the whole question may take; a login profile that is slower than this is not asked about again. */
const LOGIN_SHELL_PROBE_TIMEOUT = seconds(5);

/**
 * Run by `sh`: finds the passwd shell (`getent`, else macOS `dscl`), asks it for `fy` once without and once with `-l`, and
 * says `same` or `another`. Only a path answer counts (a profile that prints text is not a program); a shell it cannot find
 * exits 3. Nothing is written and no secret is read.
 */
const LOGIN_SHELL_PROBE_SCRIPT = `
s=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)
[ -n "$s" ] || s=$(dscl . -read "/Users/$(id -un)" UserShell 2>/dev/null | awk '{print $2}')
{ [ -n "$s" ] && [ -x "$s" ]; } || exit 3
a=$("$s" -c 'command -v fy' 2>/dev/null </dev/null | tail -n 1)
b=$("$s" -lc 'command -v fy' 2>/dev/null </dev/null | tail -n 1)
case $a in /*) ;; *) a= ;; esac
case $b in /*) ;; *) b= ;; esac
if [ -z "$a$b" ] || [ "$a" = "$b" ] || { [ -n "$a" ] && [ -n "$b" ] && [ "$a" -ef "$b" ]; }; then echo same; else echo another; fi
`;

export class LoginShellProbe {
  readonly #spawn: SpawnPort;
  readonly #signal: AbortSignal | undefined;
  readonly #answers = new Map<string, Promise<boolean>>();

  constructor(spawn: SpawnPort, signal?: AbortSignal) {
    this.#spawn = spawn;
    this.#signal = signal;
  }

  /** True only when a login shell was PROVED to find another `fy`. Asked once per account (a runtime id, or none) per daemon start. */
  foundAnotherFy(account: string | undefined): Promise<boolean> {
    const key = account ?? '';
    let answer = this.#answers.get(key);
    if (answer === undefined) {
      answer = this.#ask();
      this.#answers.set(key, answer);
    }
    return answer;
  }

  async #ask(): Promise<boolean> {
    try {
      this.#signal?.throwIfAborted();
      const result = await this.#spawn.run('sh', ['-c', LOGIN_SHELL_PROBE_SCRIPT], {
        timeout: LOGIN_SHELL_PROBE_TIMEOUT,
        signal: this.#signal,
        maxBytes: 4096,
      });
      return result.exitCode === 0 && result.stdout.trim() === 'another';
    } catch {
      return false;
    }
  }
}
