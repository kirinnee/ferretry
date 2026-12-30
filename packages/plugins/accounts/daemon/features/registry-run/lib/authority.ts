import type { AccountSwitch } from '../../../../contract/wire.ts';
import {
  type AccountList,
  type SignInChain,
  type SignInRuleRecord,
  type SignInSummary,
  placeKeys,
  signInRuleEffective,
} from '../../../../contract/routes/index.ts';
import type { RegistryRunResult } from '../../../../contract/registry-run.ts';
import type { JustInTimeGrants } from '../../../lib/just-in-time/service.ts';
import type { SignInRuleService } from '../../../lib/sign-in-rules/service.ts';
import { scopeCovers } from '../../../lib/sign-in-grants/matcher.ts';

export interface RegistryLease {
  readonly registry: string;
  check(): Promise<boolean>;
  holds(): boolean;
  /** Spend one use at the final synchronous spawn gate. A lease can be claimed only once. */
  claim(): boolean;
}
export interface RegistryAuthorityDeps {
  readonly grants: Pick<JustInTimeGrants, 'need' | 'lease'>;
  readonly rules: Pick<SignInRuleService, 'fillable' | 'verified' | 'fillCheck' | 'used'> &
    Partial<Pick<SignInRuleService, 'projectFillAllowed'>>;
  readonly switchOf: (account: SignInSummary['account']) => AccountSwitch | Promise<AccountSwitch>;
  readonly projectOf: (ferret: string) => Promise<string | undefined>;
  readonly listing: () => Promise<Pick<AccountList, 'accounts' | 'signIns'>>;
  readonly now: () => number;
}

/** A switch is never authority for all projects: bind the actual rule, revision, host and stamped project at use. */
export class RegistryAuthority {
  readonly #pending = new Map<string, number>();
  constructor(private readonly deps: RegistryAuthorityDeps) {}

  async acquire(
    ferret: string,
    signIn: SignInSummary,
    label: string,
    registry: string,
  ): Promise<{ readonly lease: RegistryLease } | RegistryRunResult> {
    const setting = await this.deps.switchOf(signIn.account);
    // `holds()` is synchronous (the last gate before exec), so it compares against the switch as last read by `check()`.
    let latest: AccountSwitch | undefined = setting;
    if (setting === 'never') return { status: 'refused', why: 'This account is set to Never for ferrets.' };
    const chain: SignInChain = {
      profile: 'registry',
      registry,
      root: signIn.id,
      target: signIn.id,
      needs: [signIn.id],
      nodes: [
        {
          signIn: signIn.id,
          account: { id: signIn.account, label },
          place: { kind: 'site', domains: [registry], match: [] },
          signedIn: false,
        },
      ],
    };
    // Stamp before any I/O. A revoke wins over an in-flight check even if a later yes replaces it.
    const live = this.deps.grants.lease(ferret, chain);
    let project = await this.deps.projectOf(ferret).catch(() => undefined);
    const covers = (record: SignInRuleRecord): boolean => {
      const effective = signInRuleEffective(record, this.deps.now());
      return (
        record.body.surface === 'page' &&
        record.body.signIn === signIn.id &&
        record.body.pins.account === signIn.account &&
        record.body.pins.placeKeys.includes(registry) &&
        scopeCovers(record.body.scope, ferret, project) &&
        effective.status === 'active' &&
        (effective.remaining ?? Number.POSITIVE_INFINITY) >
          (this.#pending.get(`${record.body.id}:${record.body.revision}`) ?? 0) &&
        effective.fields.includes('password') &&
        this.deps.rules.verified(record.body.id, record.body.revision) &&
        (record.body.scope.kind !== 'project' ||
          (this.deps.rules.projectFillAllowed?.(record.body.id, record.body.revision, ferret) ??
            record.body.projectFill === true))
      );
    };
    const rule = setting === 'auto' ? this.deps.rules.fillable().find(covers) : undefined;
    if (setting === 'auto' && rule === undefined)
      return {
        status: 'refused',
        why: 'Use automatically does not cover this ferret’s stamped project and registry. Ask the owner to approve that scope or select Ask first.',
      };
    const verdict = await this.deps.grants.need(ferret, chain);
    if (verdict.kind === 'asked')
      return {
        status: 'waiting',
        request: verdict.ask,
        why: 'The owner has a request open for this registry login. Call again after they answer.',
      };
    if (verdict.kind !== 'clear') return { status: 'refused', why: verdict.message };
    let present = false;
    let claimed = false;
    const holds = (): boolean =>
      live() &&
      present &&
      latest === setting &&
      (rule === undefined ||
        this.deps.rules
          .fillable()
          .some(
            record => record.body.id === rule.body.id && record.body.revision === rule.body.revision && covers(record),
          ));
    const lease: RegistryLease = {
      registry,
      holds,
      claim: () => {
        if (claimed || !holds()) return false;
        claimed = true;
        if (rule !== undefined) {
          const key = `${rule.body.id}:${rule.body.revision}`;
          this.#pending.set(key, (this.#pending.get(key) ?? 0) + 1);
          void this.deps.rules
            .used(rule.body.id, rule.body.revision, ferret)
            .catch(() => undefined)
            .finally(() => {
              const left = (this.#pending.get(key) ?? 1) - 1;
              if (left === 0) this.#pending.delete(key);
              else this.#pending.set(key, left);
            });
        }
        return true;
      },
      check: async () => {
        project = await this.deps.projectOf(ferret).catch(() => undefined);
        latest = await (async () => await this.deps.switchOf(signIn.account))().catch(() => undefined);
        const listing = await this.deps.listing().catch(() => undefined);
        present =
          listing?.accounts.some(account => account.id === signIn.account && account.kind === 'api-key') === true &&
          listing.signIns.some(
            each =>
              each.id === signIn.id &&
              each.account === signIn.account &&
              each.method.kind === 'password' &&
              each.via === undefined &&
              each.place.kind === 'site' &&
              placeKeys(each.place).includes(registry),
          );
        if (
          rule !== undefined &&
          (await this.deps.rules.fillCheck(rule.body.id, rule.body.revision).catch(() => 'unknown')) !== 'ok'
        )
          return false;
        return holds();
      },
    };
    return (await lease.check())
      ? { lease }
      : { status: 'refused', why: 'The registry approval changed or ended, so nothing ran.' };
  }
}
