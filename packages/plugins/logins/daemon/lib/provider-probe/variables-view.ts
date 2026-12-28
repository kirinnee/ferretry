/**
 * The variables of an environment login, one row per variable and half, as they may travel: a plain value, the NAMES of the secrets
 * it is made from, or hidden. The login's page shows these rows, and where its key may go is decided from the very same ones
 * (`contract/maker-address.ts`), so a Test and a quota read can never judge two different logins.
 */
import type { Credential } from '../shared/credential.ts';
import { TOOL_HALVES, toolHalfEnv } from '../shared/halves.ts';
import { type HarnessKind, harnessKey, supportedKinds } from '../shared/harness.ts';
import { hiddenValue } from '@ferretry/std/credential-words';
import type { LoginEnvironmentVariable } from '../../../contract/index.ts';
import { secretReferencesIn } from '@ferretry/core-vault/contract';

/** One variable as it may travel. */
function variableView(
  name: string,
  value: string,
  held: ReadonlySet<string> | undefined,
  harness?: HarnessKind,
  tool?: (typeof TOOL_HALVES)[number],
): LoginEnvironmentVariable {
  const half = tool === undefined ? (harness === undefined ? {} : { harness: harnessKey(harness) }) : { tool };
  const secrets = secretReferencesIn(value);
  if (secrets.length > 0) {
    return {
      name,
      kind: 'secret',
      secrets: [...secrets],
      set: held !== undefined && secrets.every(s => held.has(s)),
      ...half,
    };
  }
  if (hiddenValue(name, value, 'settings')) return { name, kind: 'hidden', ...half };
  return { name, kind: 'plain', value, ...half };
}

const byName = ([left]: readonly [string, string], [right]: readonly [string, string]): number =>
  left < right ? -1 : 1;

/**
 * Every variable, each group sorted by name: the shared ones untagged, then — for a login that drives
 * both CLIs — each half's own, tagged with its half, Claude Code's first.
 */
export function variablesView(
  credential: Credential,
  held: ReadonlySet<string> | undefined,
): LoginEnvironmentVariable[] {
  const shared = Object.entries(credential.env ?? {})
    .toSorted(byName)
    .map(([name, value]) => variableView(name, value, held));
  const own = supportedKinds().flatMap(harness =>
    Object.entries(credential[harness]?.env ?? {})
      .toSorted(byName)
      .map(([name, value]) => variableView(name, value, held, harness)),
  );
  // The tool halves last, each tagged with its tool: a person edits them as the halves they are.
  const tools = TOOL_HALVES.flatMap(tool =>
    Object.entries(toolHalfEnv(credential, tool) ?? {})
      .toSorted(byName)
      .map(([name, value]) => variableView(name, value, held, undefined, tool)),
  );
  return [...shared, ...own, ...tools];
}
