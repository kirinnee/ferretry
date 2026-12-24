/**
 * What is different when a ferret's folder is the person's OWN home folder (docs/repo-trust.md › Your own home folder). Pure.
 *
 * - {@link denyAndAskOnly}: a Claude Code ferret there starts WITHOUT the approval, pinned to the documents it read reduced to the
 *   two keys that can only take a permission AWAY (`permissions.deny`, `permissions.ask`). Nothing else of those files reaches the
 *   launch: no `allow`, mode, directories, env, hooks, status line, helpers or plugins. The reduced document is BUILT from those
 *   two keys, never made by deleting the rest, so a key nobody thought of cannot ride along.
 * - {@link ownHomeNote}: Codex and Kiro read the home's own files themselves and Ferretry cannot leave them out, so they are asked
 *   about as ever; this is the one sentence that says why. It rides at the END of `read.line` (no wire field), so the refusal, the
 *   panel and the ask all carry it.
 */
import type { RepoFilesFamily } from './surface.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The only two keys of a Claude settings document an own-home launch keeps. */
const KEPT_PERMISSION_KEYS = ['deny', 'ask'] as const;

/**
 * The documents reduced to `permissions.deny` and `permissions.ask`, order kept; a document with neither is left out. `undefined`
 * when ANY of them is of another shape (`permissions` not an object, a `deny` or `ask` that is not an array of strings): that is
 * never dropped quietly, the caller asks as for any repository.
 */
export function denyAndAskOnly(
  documents: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] | undefined {
  const kept: Record<string, unknown>[] = [];
  for (const document of documents) {
    const permissions = document.permissions;
    if (permissions === undefined) continue;
    if (!isRecord(permissions)) return undefined;
    const rules: Record<string, string[]> = {};
    for (const key of KEPT_PERMISSION_KEYS) {
      const value = permissions[key];
      if (value === undefined) continue;
      if (!Array.isArray(value) || !value.every((rule): rule is string => typeof rule === 'string')) return undefined;
      rules[key] = [...value];
    }
    if (Object.keys(rules).length > 0) kept.push({ permissions: rules });
  }
  return kept;
}

const PROGRAM = { codex: 'Codex', kiro: 'Kiro' } as const;

/** The sentence for a family that reads the home's files itself; `undefined` for Claude (it starts without an approval there). */
export function ownHomeNote(family: RepoFilesFamily): string | undefined {
  if (family === 'claude') return undefined;
  const name = PROGRAM[family];
  return `This is your home folder, so these are your own ${name} settings. ${name} reads them by itself and Ferretry cannot leave them out.`;
}
