/**
 * An environment login as the Logins screen shows it (docs/provider-presets.md): each variable as a
 * plain value or as the NAMES of the secrets it is made from with "set ✓", its cloud credential
 * reference in words, its Codex provider, its preset, what it still needs, and its Test.
 *
 * NO VALUE OF A SECRET IS HERE, AND NONE IS READ. Whether a secret is set is a NAME lookup in the
 * store's listing; a variable whose value looks like a key and is not a reference — which a file would
 * have been refused for, so it can only be a hand edit the watcher has not judged yet — is reported
 * as hidden rather than shown.
 */
import type { Credential } from '../shared/credential.ts';
import { cloudCredentialSentence, cloudCredentialVariable, parseCloudCredential } from '../shared/environment.ts';
import { credentialCodexProvider, credentialEnvironments, TOOL_HALVES, toolHalfEnv } from '../shared/halves.ts';
import { type HarnessKind, harnessKey, supportedKinds } from '../shared/harness.ts';
import type { ProviderPreset } from '../presets/schema.ts';
import { hiddenValue } from '@ferretry/std/credential-words';
import type { LoginEnvironment, LoginEnvironmentVariable } from '../../../contract/index.ts';
import { restingParts } from '../../../contract/half-setup.ts';
import { presetHalfAddress } from '../presets/half-address.ts';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { planProviderProbe } from './plan.ts';
import { presetTestAct } from './presets.ts';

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

/**
 * The environment part of one login's row. `held` is the store's secret names, or `undefined` when the
 * store cannot be listed — every secret then reads as not set, and nothing reads as missing, because a
 * store that cannot be read is not a store that is empty.
 */
export function credentialEnvironmentView(
  credential: Credential,
  presets: readonly ProviderPreset[],
  held: ReadonlySet<string> | undefined,
): LoginEnvironment {
  const preset = credential.preset === undefined ? undefined : presets.find(entry => entry.id === credential.preset);
  const variables = variablesView(credential, held);
  // Per half, never merged by name: two halves may name one variable with two different secrets.
  const named = [
    ...new Set(
      credentialEnvironments(credential).flatMap(env => Object.values(env).flatMap(value => secretReferencesIn(value))),
    ),
  ];
  const codexProvider = credentialCodexProvider(credential);
  const resting = restingParts(credential, presetHalfAddress(preset));
  const reference =
    credential.cloudCredential === undefined ? undefined : parseCloudCredential(credential.cloudCredential);
  const variable = reference === undefined ? undefined : cloudCredentialVariable(reference);
  return {
    ...(preset === undefined ? {} : { preset: { id: preset.id, label: preset.label, docs: preset.docs } }),
    ...(credential.preset !== undefined && preset === undefined ? { missingPreset: credential.preset } : {}),
    variables,
    ...(reference === undefined || credential.cloudCredential === undefined
      ? {}
      : {
          cloudCredential: {
            reference: credential.cloudCredential,
            kind: reference.kind,
            sentence: `Uses ${cloudCredentialSentence(reference)}. It is named here, never copied.`,
            ...(variable === undefined ? {} : { variable }),
          },
        }),
    ...(codexProvider === undefined
      ? {}
      : {
          codexProvider: {
            id: codexProvider.id,
            name: codexProvider.name ?? codexProvider.id,
            ...(codexProvider.baseUrl === undefined ? {} : { baseUrl: codexProvider.baseUrl }),
          },
        }),
    ...(resting.length === 0 ? {} : { resting: resting.map(part => part.sentence), restingParts: resting }),
    quotaSource: preset?.quota.source ?? 'transcript-pricing',
    missingSecrets: held === undefined ? [] : named.filter(name => !held.has(name)),
    test: testAct(credential, preset),
  };
}

/** Whether this login can be tested now, and what it would spend. */
function testAct(credential: Credential, preset: ProviderPreset | undefined): LoginEnvironment['test'] {
  if (preset === undefined) {
    return {
      available: false,
      reason:
        credential.preset === undefined
          ? 'Can’t test this one here. Start an agent with it to check.'
          : `Preset ${credential.preset} is not on this machine any more, so Ferretry does not know how to test this login.`,
    };
  }
  const act = presetTestAct(preset.test);
  if (!act.available) return act;
  const plan = planProviderProbe(preset, credential);
  return 'reason' in plan ? { available: false, reason: plan.reason } : act;
}

const byName = ([left]: readonly [string, string], [right]: readonly [string, string]): number =>
  left < right ? -1 : 1;

/**
 * Every variable, each group sorted by name: the shared ones untagged, then — for a login that drives
 * both CLIs — each half's own, tagged with its half, Claude Code's first.
 */
function variablesView(credential: Credential, held: ReadonlySet<string> | undefined): LoginEnvironmentVariable[] {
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
