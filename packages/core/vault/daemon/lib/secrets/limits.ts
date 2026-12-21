/**
 * THE DECISIONS A SECRET'S OWN LIMITS MAKE (docs/secrets.md › Per-secret limits): which hosts it may be sent to, which
 * programs may receive it. Pure of any file or process: the limits are read through {@link SecretLimitsSource} and a
 * program is proven through {@link ProgramProof}, both injected.
 *
 * FAIL CLOSED. A secret whose limits cannot be read is refused, and so is a program that cannot be proven for a secret
 * that names programs. EMPTY LISTS MEAN ANY: a secret with no limits behaves exactly as it did before limits existed.
 *
 * EVERY REFUSAL NAMES THE SECRET, THE HOST OR PROGRAM AND THE RULE, NEVER A VALUE, and is reported to the
 * {@link LimitRefusals} sink by name, which the daemon writes to the security log.
 */

import {
  hostPermitted,
  hostRefusal,
  limitsUnreadable,
  secretLabel,
  programPermitted,
  programRefusal,
  programUnproven,
  rowOfKey,
  type PutSecretLimitsBody,
  type SecretLimits,
  type SecretLimitsResult,
  type SecretLimitsView,
  type SecretName,
  suggestedHosts,
  UNLIMITED,
} from '../../../contract/index.ts';

/** What one secret's limits are right now, or that they cannot be known. */
export type LimitsAnswer = { readonly kind: 'limits'; readonly limits: SecretLimits } | { readonly kind: 'unreadable' };

/** Where limits are read: synchronous, because they are held in memory by the config service. */
export interface SecretLimitsSource {
  /** `key` is the stored key of the RESOLVED secret: the plain name for the machine, `project:<id>:NAME` or `ferret:<id>:NAME`. */
  of(key: string): LimitsAnswer;
  /** The editor's view of these secrets (by stored key): limits in effect, a suggestion, and any widening waiting for the owner. */
  view(keys: readonly string[]): readonly SecretLimitsView[];
}

/** No limits anywhere: the source a store without the side file behaves as. */
export const NO_LIMITS: SecretLimitsSource = {
  of: () => ({ kind: 'limits', limits: UNLIMITED }),
  view: keys =>
    keys.map(key => ({
      ...rowOfKey(key),
      hosts: [],
      programs: [],
      suggestedHosts: [...suggestedHosts(rowOfKey(key).name)],
    })),
};

/** Whether a secret has ANY limit, or its limits cannot be read (fail closed): such a secret never goes in every terminal. */
export function hasAnyLimit(source: SecretLimitsSource, name: SecretName): boolean {
  const answer = source.of(name);
  return answer.kind === 'unreadable' || answer.limits.hosts.length > 0 || answer.limits.programs.length > 0;
}

/** A program the daemon has proven: the canonical absolute path of the file that will run, and a recheck before exec. */
export interface ProvenProgram {
  readonly path: string;
  /** Rechecks the same identity immediately before it runs; false means it changed since it was proven. */
  verify(): Promise<boolean>;
}

/** Proving which file a command name is, without running it. Never decided from the argv string alone. */
export interface ProgramProof {
  prove(program: string): Promise<ProvenProgram | undefined>;
}

/** Nothing can be proven: a secret with a program limit is refused. */
export const NO_PROOF: ProgramProof = { prove: async () => undefined };

/** One refusal, by name: the secret, what was refused, and the sentence. Never a value. */
export interface LimitRefusal {
  /** The stored key of the resolved secret (the plain name for the machine). */
  readonly secret: string;
  readonly kind: 'host' | 'program' | 'unreadable';
  readonly target: string;
  readonly why: string;
}

/** Where a refusal is recorded (the security log, by name). Must never throw into the caller. */
export interface LimitRefusals {
  refused(event: LimitRefusal): void;
}

export const IGNORE_REFUSALS: LimitRefusals = { refused: () => undefined };

/** The host of a request URL as `allowedDestination` compares it, or undefined for a URL that does not parse. */
export function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The outbound half: undefined to proceed, or the sentence that refuses `name` for `host`. */
export function refuseHost(
  limits: SecretLimitsSource,
  refusals: LimitRefusals,
  name: string,
  host: string,
): string | undefined {
  const answer = limits.of(name);
  const refusal: LimitRefusal | undefined =
    answer.kind === 'unreadable'
      ? { secret: name, kind: 'unreadable', target: host, why: limitsUnreadable(name) }
      : hostPermitted(answer.limits, host)
        ? undefined
        : { secret: name, kind: 'host', target: host, why: hostRefusal(name, host, answer.limits) };
  if (refusal === undefined) return undefined;
  refusals.refused(refusal);
  return refusal.why;
}

/**
 * The outbound half for a use that names NO destination (`kernel.secrets.resolve` hands the value to plugin code, which
 * may send it anywhere): a secret with a host list is refused; one with no list, or no limits, proceeds. Fail closed.
 */
export function refuseUnnamedHost(
  limits: SecretLimitsSource,
  refusals: LimitRefusals,
  name: string,
): string | undefined {
  const answer = limits.of(name);
  const refusal: LimitRefusal | undefined =
    answer.kind === 'unreadable'
      ? { secret: name, kind: 'unreadable', target: '(no host named)', why: limitsUnreadable(name) }
      : answer.limits.hosts.length === 0
        ? undefined
        : {
            secret: name,
            kind: 'host',
            target: '(no host named)',
            why: `${secretLabel(name)} may only be sent to ${answer.limits.hosts.join(', ')}, and this use names no host (the secret's host limit)`,
          };
  if (refusal === undefined) return undefined;
  refusals.refused(refusal);
  return refusal.why;
}

/** What admitting one run answered: go ahead (running `path` when a program was proven), or the sentence that refuses. */
export type UseAdmission =
  | { readonly kind: 'admitted'; readonly proven?: ProvenProgram; readonly limited?: readonly string[] }
  | { readonly kind: 'refused'; readonly why: string };

/**
 * The program half. Every secret the run names is asked; only when one names programs is the command proven, ONCE, and
 * the proven path (never the argv string) is what each list is compared with and what is then run.
 */
export async function admitUse(
  limits: SecretLimitsSource,
  proof: ProgramProof,
  refusals: LimitRefusals,
  names: readonly string[],
  program: string,
): Promise<UseAdmission> {
  const refuse = (refusal: LimitRefusal): UseAdmission => {
    refusals.refused(refusal);
    return { kind: 'refused', why: refusal.why };
  };
  const limited: { readonly name: string; readonly limits: SecretLimits }[] = [];
  for (const name of names) {
    const answer = limits.of(name);
    if (answer.kind === 'unreadable')
      return refuse({ secret: name, kind: 'unreadable', target: program, why: limitsUnreadable(name) });
    if (answer.limits.programs.length > 0) limited.push({ name, limits: answer.limits });
  }
  const [first] = limited;
  if (first === undefined) return { kind: 'admitted' };
  const proven = await proof.prove(program);
  // Unproven fails closed on the first limited secret: no path to compare, so none may be run.
  if (proven === undefined)
    return refuse({ secret: first.name, kind: 'program', target: program, why: programUnproven(first.name, program) });
  for (const { name, limits: own } of limited) {
    if (!programPermitted(own, proven.path))
      return refuse({
        secret: name,
        kind: 'program',
        target: proven.path,
        why: programRefusal(name, proven.path, own),
      });
  }
  return { kind: 'admitted', proven, limited: limited.map(item => item.name) };
}

/** What setting limits answered: the limits now in effect (and what still waits for the owner), or why it was refused. */
export type SetLimitsOutcome =
  | { readonly kind: 'set'; readonly result: SecretLimitsResult }
  | { readonly kind: 'refused'; readonly message: string };

/** The one writer of a secret's limits: the config service, so a widening is held for the owner and a narrowing is not. */
export interface SecretLimitsAdmin {
  /** `key` is a stored key (the plain name for the machine). */
  set(key: string, body: PutSecretLimitsBody): Promise<SetLimitsOutcome>;
}
