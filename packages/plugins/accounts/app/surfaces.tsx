import { useViewPlace } from '@ferretry/app';
import type { PanelProps, RendererProps } from '@ferretry/kernel/manifest';
import { SignInApprovalOnScreenSchema, signInApprovalRefOfKey } from '../contract/sign-in-approval-keys.ts';
import { AccountsSurface } from './features/accounts/accounts-surface.tsx';
import { AlwaysUseLine } from './features/accounts/always-use-line.tsx';
import { IdentityAccounts } from './features/accounts/identity-accounts.tsx';
import { DeviceRuleNote } from './features/secure-copy/device-rule-note.tsx';
import { CopyRulesSurface } from './features/secure-copy/copy-rules-surface.tsx';
import { SignInRuleOffer } from './features/secure-copy/sign-in-rule-offer.tsx';
import { SignInRuleSuggestionHost } from './features/secure-copy/sign-in-rule-suggestion-host.tsx';
import { SignInRulesSurface } from './features/secure-copy/sign-in-rules-surface.tsx';
import { TaskPlanHost } from './features/secure-copy/task-plan-host.tsx';
import { TaskPlansSurface } from './features/secure-copy/task-plans-surface.tsx';
import { DeviceCodeHost } from './features/sign-in-approval/device-code-host.tsx';
import { OpenRequest } from './features/sign-in-approval/open-request.tsx';
import { PhoneApprovalHost } from './features/sign-in-approval/phone-approval-host.tsx';
import { RecipeProposalHost } from './features/sign-in-approval/recipe-proposal-host.tsx';
import { InputCodesPanel } from './features/two-factor/input-codes-panel.tsx';
import { TwoFactorSeedHost } from './features/two-factor/two-factor-seed-host.tsx';
import type { RuleLinkHold } from './lib/rule-link.ts';
import { requestCardOf } from './lib/sign-in-request.ts';
import { type AccountsPasskeys, useAccountsPasskeys } from './passkeys.ts';
import type { AccountsClient } from './shell.tsx';

/** Settings › ‹machine› › Accounts: sign-ins, saved logins and 2FA keys (today's Accounts screen). */
export function accountsTab(client: AccountsClient) {
  return function AccountsTab() {
    const asks = useAccountsPasskeys(client);
    return (
      <AccountsSurface
        client={client}
        {...(asks === undefined ? {} : { addKey: asks.addKey, askPasskey: asks.signInRule })}
      />
    );
  };
}

/**
 * Settings › ‹machine› › Secure copy: the pastes approved in advance, the task plans live on this machine and the
 * standing sign-in rules (today's Secure copy panel). What only narrows needs no passkey; what would widen asks the
 * app's one prompt (Access's), bound to this machine and the staged change. Where nothing can ask, it is refused with
 * today's no-passkey words and the stage is dropped.
 */
export function secureCopyTab(client: AccountsClient, ruleLink?: RuleLinkHold) {
  return function SecureCopyTab() {
    const asks = useAccountsPasskeys(client);
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <CopyRulesSurface client={client} {...(asks === undefined ? {} : { askPasskey: asks.pasteRule })} />
        <TaskPlansSurface client={client} />
        <SignInRulesSurface
          client={client}
          {...(asks === undefined ? {} : { askPasskey: asks.signInRule })}
          {...(ruleLink === undefined ? {} : { ruleLink })}
        />
      </div>
    );
  };
}

/**
 * `access.device-note`: under a paired device's Revoke, the count of standing rules its passkey approved. The shell hands
 * the device's id as `subject`; a panel without one (nothing to count) draws nothing.
 */
/**
 * `browsers.identity-accounts`: under each browser identity in Settings › Browser, the accounts Accounts has noticed live there.
 * The identity's key rides beside `subject` as a prop; the panel reads the one route and draws names and hosts.
 */
export function identityAccountsPanel(client: AccountsClient) {
  return function IdentityAccountsPanel(slot: PanelProps) {
    const identity = (slot as { readonly identity?: unknown }).identity;
    return typeof identity === 'string' ? <IdentityAccounts client={client} identity={identity} /> : null;
  };
}

export function deviceRuleNotePanel(client: AccountsClient) {
  return function DeviceRuleNotePanel({ subject }: { readonly subject?: string }) {
    return subject === undefined ? null : <DeviceRuleNote client={client} deviceId={subject} />;
  };
}

/**
 * `vault.input-settled`: after an input card the owner settled with a saved account, "Don't ask again" for the sign-in
 * that tap used. The shell hands the card's ids as props (the ferret is also the `subject`); the offer re-reads
 * everything it draws from the daemon and offers nothing it cannot prove.
 */
export function signInRuleOfferPanel(client: AccountsClient) {
  // The slot's props ride beside `subject` at runtime (`PanelProps` names only the shell's own two): the offer checks their shape.
  return function SignInRuleOfferPanel(slot: PanelProps) {
    const asks = useAccountsPasskeys(client);
    return (
      <SignInRuleOffer client={client} slot={slot} {...(asks === undefined ? {} : { askPasskey: asks.signInRule })} />
    );
  };
}

/**
 * `vault.input-card-codes`: under an input card that asks for a one-time code, "Set up automatic codes" (the owner's 2FA
 * key, saved only with a passkey bound to that save). The shell hands the card's ids as props; the panel reads the
 * accounts itself and draws nothing it cannot prove, and nothing at all where no passkey can be asked.
 */
export function inputCodesPanel(client: AccountsClient) {
  return function InputCodes(slot: PanelProps) {
    const asks = useAccountsPasskeys(client);
    return <InputCodesPanel client={client} slot={slot} {...(asks === undefined ? {} : { addKey: asks.addKey })} />;
  };
}

/**
 * `vault.input-settled`: after an input card the owner settled with a saved account, one quiet "Always use for
 * <project>". The owner's tap on it is the permission; it is drawn only for what the daemon itself would match.
 */
export function alwaysUsePanel(client: AccountsClient) {
  return function AlwaysUse(slot: PanelProps) {
    return <AlwaysUseLine client={client} slot={slot} />;
  };
}

/** Where to answer an ask whose kind has no card of its own. */
const ANSWER_ELSEWHERE = {
  'rule-suspended': 'Approve it again under Settings › Secure copy › Standing sign-in rules, or answer it with fy.',
} as const;
const PLAIN_FALLBACK = 'Answer it with fy.';

/**
 * `ask:sign-in-approval`: the daemon's own approval cards, drawn only from the daemon-set ref. A staged 2FA seed is the
 * owner's seed card; a task plan, a ferret's rule suggestion, an approve-on-phone push and a ferret's recipe proposal
 * (Approve / Decline, pinned to the text drawn) each have their card, read from the daemon by id (never from the ask's text).
 * A suspended rule is shown as the daemon's words and where to act, as today's agenda showed it. A ref this half does not know draws plain.
 */
export function signInApprovalRenderer(client: AccountsClient) {
  return function SignInApproval({ value }: RendererProps) {
    return signInApprovalCard(client, value, useAccountsPasskeys(client), useViewPlace()?.daemon);
  };
}

/**
 * The card for one ask, with the passkey asks of its machine (`undefined` where nothing can ask). On a machine the ask
 * page knows (`daemon`), an approve-on-phone, a recipe suggestion and a 2FA key are answered in the Requests modal, which
 * names the ferret, account, site and profile: the page draws the daemon's words and a button that opens it there.
 */
export function signInApprovalCard(
  client: AccountsClient,
  value: unknown,
  asks: AccountsPasskeys | undefined,
  daemon?: string,
) {
  const ask = SignInApprovalOnScreenSchema.safeParse(value);
  if (!ask.success) return null;
  const card = signInApprovalRefOfKey(ask.data.raiseKey);
  const { ferret, subject, why, context } = ask.data;
  if (
    daemon !== undefined &&
    ask.data.ask !== undefined &&
    (requestCardOf(ask.data.raiseKey) !== undefined || card?.kind === 'sign-in-grant' || card?.kind === 'sign-in-stop')
  )
    return <OpenRequest daemon={daemon} ask={ask.data.ask} subject={subject} why={why} />;
  if (card !== undefined) {
    if (card.kind === 'two-factor-seed')
      return (
        <TwoFactorSeedHost
          client={client}
          item={{ twoFactorSeed: { stage: card.stage }, subject, why, context }}
          {...(asks === undefined ? {} : { addKey: asks.addKey })}
        />
      );
    if (card.kind === 'task-plan')
      return (
        <TaskPlanHost
          client={client}
          ferret={ferret}
          planId={card.planId}
          agentName={ferret}
          {...(asks === undefined ? {} : { askPasskey: asks.taskPlan })}
        />
      );
    if (card.kind === 'rule-suggestion')
      return (
        <SignInRuleSuggestionHost
          client={client}
          suggestionId={card.suggestion}
          ferret={ferret}
          agentName={ferret}
          {...(asks === undefined ? {} : { askPasskey: asks.signInRule })}
        />
      );
    if (card.kind === 'phone-approval')
      return <PhoneApprovalHost client={client} approvalId={card.id} ferret={ferret} />;
    if (card.kind === 'device-code') return <DeviceCodeHost client={client} requestId={card.id} ferret={ferret} />;
    if (card.kind === 'recipe-proposal')
      return <RecipeProposalHost client={client} signIn={card.signIn} proposal={card.proposal} />;
  }
  const where =
    card?.kind === 'identity-relink'
      ? 'Open Settings > Accounts, choose the account, then Link again under Where this account lives. Approve here only acknowledges the ask; it never restores the link.'
      : card?.kind === 'rule-suspended'
        ? ANSWER_ELSEWHERE[card.kind]
        : PLAIN_FALLBACK;
  return (
    <section className="kt-panel p-panel" role="status" aria-label="Sign-in approval">
      <h3 className="m-0 text-row font-semibold text-fg">{subject}</h3>
      {why === undefined ? null : <p className="mb-0 mt-1 text-cell leading-base text-muted">{why}</p>}
      <p className="mb-0 mt-1 text-cell leading-base text-faint">{where}</p>
    </section>
  );
}
