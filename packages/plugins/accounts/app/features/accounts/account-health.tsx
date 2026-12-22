import type { AccountHealth, AccountsHealth } from '../../../contract/routes/health.ts';
import type { AccountSummary } from '../../../contract/routes/index.ts';

const flags = (health: AccountHealth): string[] => [
  ...(health.reused.length > 0 ? ['Reused password'] : []),
  ...(health.strength === 'weak' ? ['Weak password'] : []),
  ...(health.old ? ['Old password'] : []),
  ...(health.twoFactorAvailable ? ['2FA available'] : []),
];

export function needsHealth(health: AccountsHealth | null | undefined, id: string): boolean {
  const found = health?.accounts[id];
  return found !== undefined && flags(found).length > 0;
}

export function HealthBadges({ health }: { readonly health: AccountHealth | undefined }) {
  if (health === undefined) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1" data-accounts-health-badges="">
      {flags(health).map(label => (
        <span key={label} className="rounded-badge border border-warn px-2 py-0.5 text-meta text-warn">
          {label}
        </span>
      ))}
    </span>
  );
}

export function AccountHealthSection({
  health,
  account,
  accounts,
}: {
  readonly health: AccountsHealth | null | undefined;
  readonly account: AccountSummary;
  readonly accounts: readonly AccountSummary[];
}) {
  const found = health?.accounts[account.id];
  return (
    <section
      aria-label="Health"
      className="flex min-w-0 flex-col gap-2 border-t border-border pt-3"
      data-accounts-health=""
    >
      <h4 className="m-0 text-cell font-semibold text-fg">Health</h4>
      {health === undefined ? (
        <p className="m-0 text-meta text-muted">Checking health…</p>
      ) : health === null ? (
        <p className="m-0 text-meta text-muted">Health could not be checked. Try refreshing Accounts.</p>
      ) : found === undefined ? (
        <p className="m-0 text-meta text-muted">
          This account is not in the health check yet. Try refreshing Accounts.
        </p>
      ) : (
        <>
          <HealthBadges health={found} />
          {found.strength === 'unchecked' ? (
            <p className="m-0 text-meta text-muted">
              No password saved here; password checks are not run. The 2FA check still is.
            </p>
          ) : (
            <p className="m-0 break-words text-meta text-muted">Password strength: {found.strength}.</p>
          )}
          {found.reused.length > 0 ? (
            <p className="m-0 break-words text-meta text-warn">
              Same password as {found.reused.length} other {found.reused.length === 1 ? 'account' : 'accounts'}:{' '}
              {found.reused.map(id => accounts.find(each => each.id === id)?.label ?? id).join(', ')}.
            </p>
          ) : null}
          {found.old ? <p className="m-0 text-meta text-muted">Account last changed more than a year ago.</p> : null}
          {found.twoFactorAvailable ? (
            <p className="m-0 text-meta text-muted">
              This site supports authenticator codes. Set up 2FA at the site, then save its seed in 2FA keys.
            </p>
          ) : null}
        </>
      )}
      <p className="m-0 text-meta text-faint">
        Checked on this machine. Breach checks are off. The 2FA site list is incomplete.
      </p>
    </section>
  );
}
