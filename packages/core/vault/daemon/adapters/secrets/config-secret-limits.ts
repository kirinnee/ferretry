import type { ConfigPort } from '@ferretry/kernel/contract';
import {
  type PutSecretLimitsBody,
  type SecretLimits,
  type SecretLimitsView,
  type SecretName,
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

  of(name: SecretName): LimitsAnswer {
    try {
      const state = this.config.fileState(VaultLimitsFile, name);
      if (state.state === 'invalid' && !state.inEffect) return { kind: 'unreadable' };
      return { kind: 'limits', limits: this.config.collection(VaultLimitsFile).get(name) ?? UNLIMITED };
    } catch {
      return { kind: 'unreadable' };
    }
  }

  view(names: readonly SecretName[]): readonly SecretLimitsView[] {
    return names.map(name => {
      const answer = this.of(name);
      const limits = answer.kind === 'limits' ? answer.limits : UNLIMITED;
      const state = (() => {
        try {
          return this.config.fileState(VaultLimitsFile, name);
        } catch {
          return undefined;
        }
      })();
      return {
        name,
        hosts: [...limits.hosts],
        programs: [...limits.programs],
        suggestedHosts: limits.hosts.length === 0 ? [...suggestedHosts(name)] : [],
        ...(state?.state === 'held' && state.sentences.length > 0 ? { held: [...state.sentences] } : {}),
        ...(answer.kind === 'unreadable' ? { unreadable: true as const } : {}),
      };
    });
  }

  async set(name: SecretName, body: PutSecretLimitsBody): Promise<SetLimitsOutcome> {
    const answer = this.of(name);
    if (answer.kind === 'unreadable')
      return { kind: 'refused', message: `config/vault-limits/${name}.yaml does not check; fix or remove it first` };
    const next: SecretLimits = {
      hosts: body.hosts ?? answer.limits.hosts,
      programs: body.programs ?? answer.limits.programs,
    };
    // An absent file is written whole (a patch edits keys that are already there); a present one by the keys that changed.
    const absent = this.config.fileState(VaultLimitsFile, name).state === 'absent';
    const outcome = await this.config.write(
      VaultLimitsFile,
      name,
      absent
        ? `hosts: ${JSON.stringify(next.hosts)}\nprograms: ${JSON.stringify(next.programs)}\n`
        : { patch: { hosts: [...next.hosts], programs: [...next.programs] } },
    );
    if (outcome.kind === 'written' || outcome.kind === 'held') {
      const held = outcome.kind === 'held' ? outcome.sentences : (outcome.stillHeld?.sentences ?? []);
      const now = this.of(name);
      const shown = now.kind === 'limits' ? now.limits : UNLIMITED;
      return { kind: 'set', result: { name, hosts: [...shown.hosts], programs: [...shown.programs], held: [...held] } };
    }
    if (outcome.kind === 'conflict')
      return { kind: 'refused', message: `${name}'s limits changed while you were editing; read them again` };
    return {
      kind: 'refused',
      message: `the limits were not accepted: ${outcome.issues.map(issue => issue.message).join('; ') || outcome.reason}`,
    };
  }
}
