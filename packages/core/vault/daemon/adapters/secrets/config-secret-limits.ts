import type { ConfigPort } from '@ferretry/kernel/contract';
import {
  type PutSecretLimitsBody,
  type SecretLimits,
  type SecretLimitsView,
  limitsFileName,
  rowOfKey,
  secretLabel,
  suggestedHosts,
  UNLIMITED,
  VaultLimitsFile,
} from '../../../contract/index.ts';
import type {
  LimitsAnswer,
  SecretLimitsAdmin,
  SecretLimitsSource,
  SetLimitsOutcome,
} from '../../lib/secrets/limits.ts';

/** The slice of the kernel's config service this adapter uses. */
export type LimitsConfig = Pick<ConfigPort, 'collection' | 'fileState' | 'write'>;

/**
 * A secret's limits as `config/vault-limits/<NAME>.yaml`, read live and written through the config service, so the
 * kernel's own rules decide the rest: a broken edit keeps the last good version, and an edit that widens is held for the
 * owner while the tighter version stays in effect.
 *
 * FAIL CLOSED: a file that does not check and has no earlier good version is `unreadable`, never "no limits".
 */
export class ConfigSecretLimits implements SecretLimitsSource, SecretLimitsAdmin {
  constructor(private readonly config: LimitsConfig) {}

  of(key: string): LimitsAnswer {
    try {
      const file = limitsFileName(key);
      const state = this.config.fileState(VaultLimitsFile, file);
      if (state.state === 'invalid' && !state.inEffect) return { kind: 'unreadable' };
      return { kind: 'limits', limits: this.config.collection(VaultLimitsFile).get(file) ?? UNLIMITED };
    } catch {
      return { kind: 'unreadable' };
    }
  }

  view(keys: readonly string[]): readonly SecretLimitsView[] {
    return keys.map(key => {
      const row = rowOfKey(key);
      const answer = this.of(key);
      const limits = answer.kind === 'limits' ? answer.limits : UNLIMITED;
      const state = (() => {
        try {
          return this.config.fileState(VaultLimitsFile, limitsFileName(key));
        } catch {
          return undefined;
        }
      })();
      return {
        ...row,
        hosts: [...limits.hosts],
        programs: [...limits.programs],
        suggestedHosts: limits.hosts.length === 0 ? [...suggestedHosts(row.name)] : [],
        ...(state?.state === 'held' && state.sentences.length > 0 ? { held: [...state.sentences] } : {}),
        ...(answer.kind === 'unreadable' ? { unreadable: true as const } : {}),
      };
    });
  }

  async set(key: string, body: PutSecretLimitsBody): Promise<SetLimitsOutcome> {
    const file = limitsFileName(key);
    const label = secretLabel(key);
    const answer = this.of(key);
    if (answer.kind === 'unreadable')
      return { kind: 'refused', message: `config/vault-limits/${file}.yaml does not check; fix or remove it first` };
    const next: SecretLimits = {
      hosts: body.hosts ?? answer.limits.hosts,
      programs: body.programs ?? answer.limits.programs,
    };
    // An absent file is written whole (a patch edits keys that are already there); a present one by the key named.
    const absent = this.config.fileState(VaultLimitsFile, file).state === 'absent';
    const outcome = await this.config.write(
      VaultLimitsFile,
      file,
      absent
        ? `hosts: ${JSON.stringify(next.hosts)}\nprograms: ${JSON.stringify(next.programs)}\n`
        : // Only the list the person named: the other one is not sent, so a save of one never puts back what a second
          // save of the other just changed, nor takes away a change of the other that waits for the owner.
          {
            patch: {
              ...(body.hosts === undefined ? {} : { hosts: [...next.hosts] }),
              ...(body.programs === undefined ? {} : { programs: [...next.programs] }),
            },
          },
    );
    if (outcome.kind === 'written' || outcome.kind === 'held') {
      const held = outcome.kind === 'held' ? outcome.sentences : (outcome.stillHeld?.sentences ?? []);
      const now = this.of(key);
      const shown = now.kind === 'limits' ? now.limits : UNLIMITED;
      return {
        kind: 'set',
        result: { ...rowOfKey(key), hosts: [...shown.hosts], programs: [...shown.programs], held: [...held] },
      };
    }
    if (outcome.kind === 'conflict')
      return { kind: 'refused', message: `${label}'s limits changed while you were editing; read them again` };
    return {
      kind: 'refused',
      message: `the limits were not accepted: ${outcome.issues.map(issue => issue.message).join('; ') || outcome.reason}`,
    };
  }
}
