/**
 * A login as the code reasons about it: the parsed `config/logins/<id>.yaml` (`LoginFile`, parsed by the kernel's
 * config layer) with its harness as the code's kind (the stored word, `claude`, `codex`) rather than the harness plugin's key.
 *
 * The cross-field rules today's `CredentialSchema.check` holds are ported as {@link credentialIssues}: the contract's
 * `LoginFileSchema` is shape only (its header says the port brings the rules), so a file that parses but breaks one is
 * reported by the sentence here instead of being launched with.
 *
 * Pure.
 */
import type { LoginFile } from '../../../contract/index.ts';
import { harnessName } from '../../../contract/harness-words.ts';
import { isBaseAddressName } from '@ferretry/std';
import { cloudCredentialVariable, parseCloudCredential, templatePlaceholders } from './environment.ts';
import {
  credentialCodexProvider,
  credentialHalf,
  credentialHalves,
  credentialHarnesses,
  credentialEnvironments,
  credentialVariables,
  hasHalves,
} from './halves.ts';
import { type HarnessKind, harnessKey, harnessKind, isKind } from './harness.ts';
import { copilotHalfIssues } from './copilot-half.ts';
import { opencodeHalfIssues } from './opencode-half.ts';

export type Credential = Omit<LoginFile, 'harness'> & { readonly harness: HarnessKind };

/** A parsed login file as the code's {@link Credential}. */
export function credentialOf(file: LoginFile): Credential {
  return { ...file, harness: harnessKind(file.harness) };
}

/** Why an address is refused on a login that is no sign-in Claude Code or Codex reads. */
export const ADDRESS_REFUSED =
  '"address" belongs only to a signed-in login of Claude Code or Codex that names none among its variables: one login has one address';

/** Whether the login is a person's sign-in (a one-year token too) that its harness can send to another address. */
export const takesAddress = (credential: Credential): boolean =>
  credential.store !== 'environment' ||
  (credential.token !== undefined &&
    credentialCodexProvider(credential) === undefined &&
    !credentialEnvironments(credential).some(env => Object.keys(env).some(isBaseAddressName)));

/**
 * WHERE THE LOGIN GOES, as its file says it: its `address`, or the one among the variables of the tool it is for (a one-year token through a gateway),
 * or the one of its Codex provider, and whether it goes through a cloud. As written: a `${secret:NAME}` stays its name, no value is read. `''`: to its maker.
 */
export function addressOf(credential: Credential): string {
  if (credential.address !== undefined) return credential.address;
  const half = credentialHalf(credential, credential.harness);
  const variables = Object.entries(half?.env ?? {});
  return [
    ...new Set([
      ...(half?.codexProvider?.baseUrl === undefined ? [] : [half.codexProvider.baseUrl]),
      ...variables.flatMap(([name, value]) => (isBaseAddressName(name) ? [value] : [])),
      ...variables.flatMap(([name, value]) => (/_USE_[A-Z]+$/u.test(name) ? [`${name}=${value}`] : [])),
    ]),
  ]
    .sort()
    .join(' ');
}

/** Every rule that spans two fields, as sentences naming the field; empty when the login is usable. */
export function credentialIssues(credential: Credential): readonly string[] {
  const issues: string[] = [];
  if (credential.address !== undefined && !takesAddress(credential)) issues.push(ADDRESS_REFUSED);
  if (credential.store !== 'environment') {
    for (const field of [
      'env',
      'preset',
      'cloudCredential',
      'codexProvider',
      'claude',
      'codex',
      'copilot',
      'opencode',
    ] as const) {
      if (credential[field] === undefined) continue;
      issues.push(
        `"${field}" belongs only to a login with store: environment — this one is store: ${credential.store}`,
      );
    }
    return issues;
  }
  const halved = hasHalves(credential);
  if (halved) {
    if (credential[credential.harness] === undefined) {
      issues.push(
        `"harness: ${credential.harness}" must name one of this login's halves (${credentialHarnesses(credential).join(', ')})`,
      );
    }
    if (credential.codexProvider !== undefined) {
      issues.push('"codexProvider" goes inside "codex:" when the login has halves');
    }
    if (credential.claude?.codexProvider !== undefined) {
      issues.push('"codexProvider" points Codex at a model provider — it goes in "codex:", not "claude:"');
    }
  } else if (credential.codexProvider !== undefined && !isKind(credential.harness, 'codex')) {
    issues.push(
      `"codexProvider" points Codex at a model provider — this login is for ${harnessName(harnessKey(credential.harness))}`,
    );
  }
  if (credential.copilot !== undefined) {
    if (credential.copilot.codexProvider !== undefined)
      issues.push('"codexProvider" points Codex at a model provider — it goes in "codex:", not "copilot:"');
    issues.push(...copilotHalfIssues(credential.copilot.env));
  }
  if (credential.opencode !== undefined) {
    if (credential.opencode.codexProvider !== undefined)
      issues.push('"codexProvider" points Codex at a model provider — it goes in "codex:", not "opencode:"');
    issues.push(...opencodeHalfIssues(credential.opencode.env));
  }
  // Any half's variable authenticates it: a tool half (Copilot, OpenCode) counts as much as a CLI half.
  const all = credentialVariables(credential);
  const sets = credentialEnvironments(credential);
  if (
    !sets.some(env => Object.keys(env).length > 0) &&
    credentialCodexProvider(credential) === undefined &&
    credential.cloudCredential === undefined
  ) {
    issues.push('a login kept in the environment must say which variables authenticate it, in "env"');
  }
  const codex = credentialHalves(credential).codex;
  const provider = codex?.codexProvider;
  if (codex !== undefined && provider !== undefined) {
    const env = codex.env;
    if (provider.keyVariable !== undefined && env[provider.keyVariable] === undefined) {
      issues.push(
        `the Codex provider sends its key from ${provider.keyVariable}, so "env" must set ${provider.keyVariable} (as \${secret:NAME})`,
      );
    }
    for (const name of templatePlaceholders(provider.baseUrl ?? '')) {
      if (env[name] === undefined)
        issues.push(`the Codex provider's base URL names {${name}}, so "env" must set ${name}`);
    }
  }
  const reference =
    credential.cloudCredential === undefined ? undefined : parseCloudCredential(credential.cloudCredential);
  const variable = reference === undefined ? undefined : cloudCredentialVariable(reference);
  if (variable !== undefined && all[variable] !== undefined) {
    issues.push(`${variable} comes from "cloudCredential" (${credential.cloudCredential}) — leave it out of "env"`);
  }
  return issues;
}
