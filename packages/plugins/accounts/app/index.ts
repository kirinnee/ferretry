import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { ruleLinkView, RULE_FRAGMENT_KEY } from './features/secure-copy/rule-link-view.tsx';
import { SignInRequestSource } from './features/sign-in-approval/request-kind.tsx';
import { readAccounts, readGitAccounts } from './features/accounts/accounts-api.ts';
import { COPY_ACCOUNTS_HOOK, copyAccountRows } from './lib/copy-rows.ts';
import { RuleLinkHold } from './lib/rule-link.ts';
import {
  accountsTab,
  alwaysUsePanel,
  deviceRuleNotePanel,
  identityAccountsPanel,
  inputCodesPanel,
  secureCopyTab,
  signInApprovalRenderer,
  signInRuleOfferPanel,
} from './surfaces.tsx';

/** Where a `#rules/<stage>` link waits between the device view that takes it and the machine's list that shows it. */
const ruleLinks = new RuleLinkHold();

/**
 * Accounts' app half (§2.3), built per machine with that machine's client: the Accounts settings tab and the 2FA seed
 * card (half a), the Secure copy settings tab (paste rules, standing sign-in rules) and the sign-in-approval
 * cards (half b). Beside them, once for the device (shell contract S3): the `#rules/<stage>?machine=…` link
 * `fy rules add` prints, which the shell takes off the address and hands to Accounts' device view.
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: { accounts: accountsTab(client), 'secure-copy': secureCopyTab(client, ruleLinks) },
      renderers: { 'ask:sign-in-approval': signInApprovalRenderer(client) },
      // Access's Add device page offers this slot under each device's Revoke; the device is its `subject`.
      panels: {
        'device-rule-note': deviceRuleNotePanel(client),
        // The Vault's input card offers `vault.input-settled` after a saved account settled it: "Don't ask again".
        'sign-in-rule-offer': signInRuleOfferPanel(client),
        // ...and "Always use for <project>" after a hand tap; `vault.input-card-codes`, under a code card: "Set up automatic codes".
        'always-use': alwaysUsePanel(client),
        'input-codes': inputCodesPanel(client),
        // Browsers' Identities page offers `browsers.identity-accounts` under each identity: "Signed-in accounts".
        'identity-accounts': identityAccountsPanel(client),
      },
    }),
  }),
  {
    // The Vault's "Copy to another machine" panel lists this machine's accounts through its `vault.copy-accounts` hook.
    hooks: {
      [COPY_ACCOUNTS_HOOK]: ({ client }) => ({
        list: async (read?: { readonly pressed?: boolean }) =>
          copyAccountRows(
            await readAccounts(client, read?.pressed === true ? { quiet: false } : { quiet: true }),
            await readGitAccounts(client, read?.pressed === true ? { quiet: false } : { quiet: true }),
          ),
      }),
    },
    fragments: [{ form: 'keyed', key: RULE_FRAGMENT_KEY }],
    device: { 'rule-link': ruleLinkView(ruleLinks) },
    // The Requests modal Asks owns draws this machine's approve-on-phone, recipe and 2FA-key cards (a view that draws nothing).
    background: { 'sign-in-requests': SignInRequestSource },
  },
);
