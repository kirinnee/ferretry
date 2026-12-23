/**
 * WHO TESTS THE WORDS OF EVERY RAISER. `notice-raisers.test.ts` finds each production file that raises something for the owner (by
 * what a raise looks like, `notice-raisers.ts`) and refuses one that is in no row below, with the sentence of what to do.
 *
 * A row is TRUE only while its test file exists, runs words through the checker (`StubAsksV2`, which checks every raise a daemon part
 * makes, or `checkNoticeWords` / `noticeWordFaults`) and says which raiser it is about (it imports the raiser, or names the `via`
 * identifier the raiser's words are made by). The test checks all three, so a row cannot be typed in without a test behind it.
 */

/** A raiser whose own test runs its words through the checker. `via`: a name the test uses when it does not import the raiser by path. */
export interface Covered {
  readonly tests: readonly string[];
  readonly via?: string;
}

/** Words of the notice, ask or push are made in another file; that one is covered (it must be a row of {@link COVERED}). */
export interface Delegates {
  readonly to: string;
  readonly reason: string;
}

const P = 'packages/';

export const COVERED: Readonly<Record<string, Covered>> = {
  [`${P}core/kernel/host/config/held-requests.ts`]: {
    tests: [`${P}core/asks/tests/integration/daemon/held-config-requests.test.ts`],
    via: 'heldRequestOf',
  },
  [`${P}plugins/agenda/daemon/index.ts`]: {
    tests: [`${P}plugins/agenda/tests/unit/daemon/buzz.test.ts`],
    via: 'stopBuzzWords',
  },
  [`${P}plugins/agenda/daemon/lib/buzz-service.ts`]: { tests: [`${P}plugins/agenda/tests/unit/daemon/buzz.test.ts`] },
  [`${P}plugins/board/daemon/adapters/spec-asks.ts`]: {
    tests: [`${P}plugins/board/tests/integration/board/spec-adapters.test.ts`],
  },
  [`${P}plugins/conversation/daemon/prompts/adapters/prompt-asks.ts`]: {
    tests: [`${P}plugins/conversation/tests/unit/daemon/prompts/notice-words.test.ts`],
    via: 'PROMPT_WHY',
  },
  [`${P}plugins/conversation/daemon/questions/adapters/question-asks.ts`]: {
    tests: [`${P}plugins/conversation/tests/integration/daemon/question-asks-cards.test.ts`],
  },
  [`${P}plugins/create/daemon/lib/spend.ts`]: { tests: [`${P}plugins/create/tests/unit/spend.test.ts`] },
  [`${P}plugins/create/daemon/lib/spend-recovery.ts`]: {
    tests: [`${P}plugins/create/tests/unit/spend-recovery-archived.test.ts`],
  },
  [`${P}plugins/git-accounts/daemon/features/merge-consent/resolver.ts`]: {
    tests: [`${P}plugins/git-accounts/tests/unit/merge-consent.test.ts`],
  },
  [`${P}plugins/git-accounts/daemon/features/signed-out/notices.ts`]: {
    tests: [`${P}plugins/git-accounts/tests/unit/signed-out.test.ts`],
  },
  [`${P}plugins/loops/daemon/lib/rounds/adapters.ts`]: {
    tests: [`${P}plugins/loops/tests/unit/rounds-e11-pure.test.ts`],
  },
  [`${P}plugins/mcp/daemon/adapters/repo-files-asks.ts`]: {
    tests: [`${P}plugins/mcp/tests/integration/repo-files-adapters.test.ts`],
  },
  [`${P}plugins/mcp/daemon/adapters/sign-in-asks.ts`]: {
    tests: [`${P}plugins/mcp/tests/integration/sign-in-asks-adapter.test.ts`],
  },
  [`${P}plugins/mcp/daemon/features/sign-in-asks/index.ts`]: {
    tests: [`${P}plugins/mcp/tests/unit/sign-in-asks.test.ts`],
  },
  [`${P}plugins/mcp/daemon/lib/evening.ts`]: { tests: [`${P}plugins/mcp/tests/unit/evening.test.ts`] },
  [`${P}plugins/mcp/daemon/lib/repo-files/service.ts`]: {
    tests: [`${P}plugins/mcp/tests/integration/repo-files-adapters.test.ts`],
  },
  [`${P}plugins/mcp/daemon/lib/sign-in-asks/service.ts`]: {
    tests: [`${P}plugins/mcp/tests/unit/sign-in-asks.test.ts`],
  },
  [`${P}plugins/plugin-host/daemon/lib/review.ts`]: {
    tests: [`${P}plugins/plugin-host/tests/unit/small-libs.test.ts`],
  },
  [`${P}plugins/tools/daemon/adapters/asks-needs.ts`]: {
    tests: [`${P}plugins/tools/tests/integration/adapters.test.ts`],
  },
  [`${P}plugins/usage/daemon/index.ts`]: {
    tests: [`${P}plugins/usage/tests/unit/notice-words.test.ts`],
    via: 'noticeWords',
  },
  'packages/core/vault/daemon/adapters/inputs/asks.ts': {
    tests: ['packages/core/vault/tests/integration/daemon/inputs/asks-sweep-race.test.ts'],
  },
  'packages/plugins/access/daemon/index.ts': {
    tests: ['packages/plugins/access/tests/integration/daemon/pairing/pair-machine-name.test.ts'],
  },
  'packages/plugins/accounts/daemon/accounts.ts': {
    tests: ['packages/plugins/accounts/tests/unit/git-view/git-view.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/device-codes/service.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/device-codes-limits.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/identity-relink.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/identity-relink.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/just-in-time/service.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/sign-in-tool.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/sign-in-approval/asks.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/sign-in-tool.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/ssh-keys/grants.ts': {
    tests: ['packages/plugins/accounts/tests/integration/daemon/ssh-end-to-end.test.ts'],
  },
  'packages/plugins/warden/daemon/asks.ts': { tests: ['packages/plugins/warden/tests/unit/dialog-watch.test.ts'] },
  'packages/plugins/warden/daemon/lib/dialog-watch.ts': {
    tests: ['packages/plugins/warden/tests/unit/dialog-watch.test.ts'],
    via: 'dialogNotice',
  },
};

export const DELEGATES: Readonly<Record<string, Delegates>> = {
  'packages/plugins/warden/daemon/lib/agenda.ts': {
    to: 'packages/plugins/warden/daemon/asks.ts',
    reason: 'the Warden’s agenda port and its types: the card is made by AsksWardenAgenda (asks.ts)',
  },
  'packages/plugins/warden/daemon/lib/sweep.ts': {
    to: 'packages/plugins/warden/daemon/asks.ts',
    reason: 'hands each escalation to the attention port; AsksWardenAgenda (asks.ts) makes the card the owner reads',
  },
  [`${P}plugins/browsers/daemon/target/tools/index.ts`]: {
    to: `${P}core/vault/daemon/adapters/inputs/asks.ts`,
    reason: 'raises a Vault input request: the card the owner reads is drawn by the Vault from the request',
  },
  [`${P}plugins/browsers/daemon/tools/recovery.ts`]: {
    to: `${P}core/vault/daemon/adapters/inputs/asks.ts`,
    reason: 'raises a Vault input request ("Sign back in to <site>"): the card is the Vault’s',
  },
  [`${P}plugins/conversation/daemon/features/questions.feature.ts`]: {
    to: `${P}plugins/conversation/daemon/questions/adapters/question-asks.ts`,
    reason: 'hands the question to QuestionAsks, which makes the card',
  },
  [`${P}plugins/loops/daemon/lib/rounds/runner.ts`]: {
    to: `${P}plugins/loops/daemon/lib/rounds/adapters.ts`,
    reason: 'hands the stopped loop’s item (made by tripAsk) to the inbox adapter',
  },
  [`${P}plugins/plugin-host/daemon/lib/service.ts`]: {
    to: `${P}plugins/plugin-host/daemon/lib/review.ts`,
    reason: 'raises the ask that reviewAsk makes',
  },
  [`${P}plugins/tools/daemon/lib/need-service.ts`]: {
    to: `${P}plugins/tools/daemon/adapters/asks-needs.ts`,
    reason: 'hands the request to AsksNeeds, which makes the ask',
  },
};

/** Files that match what a raise looks like and raise nothing for the owner: the reason says why. */
export const NOT_RAISERS: Readonly<Record<string, string>> = {
  [`${P}core/asks/daemon/index.ts`]: 'Asks itself: it takes a raise; the raising part’s tests check the words',
  [`${P}core/asks/daemon/lib/requests/service.ts`]:
    'Asks itself: it takes a raise; the raising part’s tests check the words',
  [`${P}core/asks/daemon/lib/routes/ask-routes.ts`]: 'Asks itself: its route takes a raise from a caller',
  [`${P}core/asks/daemon/lib/routes/project.ts`]: 'Asks itself: it reads who raised a row',
  [`${P}core/asks/daemon/lib/service.ts`]: 'Asks itself: it takes a raise; the raising part’s tests check the words',
  [`${P}core/asks/daemon/lib/topics/service.ts`]:
    'Asks itself: it takes a raise; the raising part’s tests check the words',
  [`${P}plugins/agenda/daemon/lib/board-wire.ts`]: 'reads `raisedBy` of a row to draw it; raises nothing',
};

/**
 * Raisers of the OTHER builders of the notice words, still to be given their test (each is in NO other row): warden (A), accounts,
 * access, logins, vault (B) and the push of pulls. The test fails for a file here that IS covered by now (so the list only shrinks), and
 * the lead of the notice words empties it. Nothing outside this list may be missing from a row.
 */
export const PENDING: Readonly<Record<string, string>> = {
  'packages/core/vault/daemon/adapters/inputs/phone-reach.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/core/vault/daemon/lib/inputs/service.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/access/daemon/lib/push/ask-buzz.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/access/daemon/lib/push/owner-value-alert.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/adapters/phone-approval/push.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/change-password/service.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/phone-approval/provider.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/phone-approval/service.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/secrets/login-recipes.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/secure-copy/account-saves.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/secure-copy/tools.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/sign-in-stop/service.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/ssh-keys/asks.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/two-factor-agenda.ts':
    'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/lib/two-factor-seeds.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/accounts/daemon/rules.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/logins/daemon/lib/health/ask-ahead.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/logins/daemon/lib/notices/service.ts': 'builder B or the lead (accounts, access, logins, vault)',
  'packages/plugins/pulls/daemon/features/watch/service.ts': 'nobody yet (the pull request push)',
  'packages/plugins/pulls/daemon/index.ts': 'nobody yet (the pull request push)',
};

/**
 * Raisers that still cut a text the owner reads with slice or clipText (the scan in `contract-text.test.ts`); each is a file of another
 * owner of the notice words, or one another lead is changing now. The test fails for a file here that no longer cuts, so the list only shrinks.
 */
export const CUT_PENDING: Readonly<Record<string, string>> = {
  [`${P}core/vault/daemon/adapters/inputs/asks.ts`]: 'the Vault’s input cards (clipText of the ask at 240 and 2048)',
  [`${P}core/vault/daemon/lib/inputs/service.ts`]:
    'the Vault’s input cards (slice of the prompt and of the agenda title)',
  [`${P}plugins/access/daemon/lib/push/owner-value-alert.ts`]:
    'access: the push of an export lists the accounts cut at 3',
  [`${P}plugins/accounts/daemon/lib/change-password/service.ts`]: 'accounts: the stopped message cut at 600',
  [`${P}plugins/accounts/daemon/lib/sign-in-stop/service.ts`]: 'accounts: the ask’s why cut at 400',
  [`${P}plugins/logins/daemon/lib/health/ask-ahead.ts`]: 'logins: the title and premise cut with clipText',
  [`${P}plugins/logins/daemon/lib/notices/service.ts`]: 'logins: the notices cut with clipText',
  [`${P}plugins/mcp/daemon/lib/repo-files/service.ts`]:
    'the list of commands: another lead (orion) changes how it is shown, in a pull request of its own',
};
