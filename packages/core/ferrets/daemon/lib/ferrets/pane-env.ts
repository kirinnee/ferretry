/**
 * What a plugin may add to a ferret's pane environment through a `pane-env` launch part (r9 B4): plain `NAME=value`
 * pairs, judged here so a plugin that asks for the wrong one is refused BY NAME and the launch says which plugin.
 *
 * A contribution may not name a variable the launch or the login owns (`PATH`, `HOME`, the harness's home, any `FY_*`, a ferret's credential under any name),
 * a token variable a `gh` or a `git` reads (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`), and may not carry a
 * `${secret…}` reference: a value is plain text, so no plugin can ask the Vault to open a secret into a pane through here.
 * The refusal text carries the plugin's id and the variable's NAME, never a value.
 *
 * `PATH` is composed, never set (r9 B10): a part's `pathPrepend` folders go first, then the `PATH` the pane already has (its
 * login's or a shell part's, which the caller passes in), else the daemon's own.
 */
import { isFerretCredentialName } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import type { LaunchPart } from '../../../contract/index.ts';

const RESERVED: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
]);
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
/** One absolute folder, one `PATH` entry: no `:` (it would be two), no control character, no `..` step. */
const FOLDER = /^\/[^:\p{Cc}]*$/u;
/** What a pane has when the daemon knows no `PATH` of its own: the system folders, never nothing. */
const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin';

/**
 * What an `env` or `shell` part sets before the launch's own names. A development shell brings TOOLS, and its variables come from
 * whatever the project exports, so none of its `FY_*` names is taken: one could name another home or another daemon.
 */
export function partEnvironment(part: LaunchPart): Readonly<Record<string, string>> {
  if (part.kind === 'env') return part.env;
  if (part.kind !== 'shell') return {};
  return Object.fromEntries(
    Object.entries(part.env).filter(([name]) => !name.startsWith('FY_') && !isFerretCredentialName(name)),
  );
}

/**
 * The `PATH` of a pane that enters a project shell: the shell's folders FIRST (its tools win, on purpose), then the
 * `PATH` the pane would have had without the shell (its login's, else the daemon's, else the system folders), so `fy` and
 * the programs the launch itself needs are still found. Each folder once, in the place it first appears; an empty entry
 * (the current folder) is dropped.
 */
export function pathBehindShell(shell: string, rest: string | undefined): string {
  const folders: string[] = [];
  for (const folder of [...shell.split(':'), ...(rest === undefined || rest === '' ? SYSTEM_PATH : rest).split(':')])
    if (folder !== '' && !folders.includes(folder)) folders.push(folder);
  return folders.join(':');
}

/** The merged pairs of every `pane-env` part (and a composed `PATH` when one asks to prepend), or the sentence that refuses the launch. */
export function paneEnvironment(
  parts: readonly LaunchPart[],
  basePath?: () => string | undefined,
): Result<Readonly<Record<string, string>>, string> {
  const merged: Record<string, string> = {};
  const prepend: string[] = [];
  for (const part of parts) {
    if (part.kind !== 'pane-env') continue;
    for (const [name, value] of Object.entries(part.env)) {
      const refused =
        !VARIABLE.test(name) ||
        RESERVED.has(name) ||
        name.startsWith('FY_') ||
        isFerretCredentialName(name) ||
        value.includes('${secret');
      if (refused)
        return err(
          `the ${part.plugin} plugin may not set ${VARIABLE.test(name) ? name : 'that variable'} in a ferret's environment, so the ferret was not started`,
        );
      merged[name] = value;
    }
    for (const folder of part.pathPrepend ?? []) {
      if (!FOLDER.test(folder) || folder.split('/').includes('..'))
        return err(
          `the ${part.plugin} plugin may only put an absolute folder first on a ferret's PATH, so the ferret was not started`,
        );
      if (!prepend.includes(folder)) prepend.push(folder);
    }
  }
  if (prepend.length > 0) {
    const known = basePath?.();
    const base = known === undefined || known === '' ? SYSTEM_PATH : known;
    merged.PATH = [...prepend, base].join(':');
  }
  return ok(merged);
}
