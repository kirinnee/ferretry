/**
 * WHO TESTS THE WORDS OF EVERY RAISER, over the whole house: it names files of many plugins, so it stands in no package's tests.
 * `notice-raisers.test.ts` finds each production file that raises something for the owner (by what a raise looks like, `raisers.ts`) and refuses one that is in no row below, with the sentence of what to do.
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
  [`${P}core/kernel/host/config/ferret-asks.ts`]: {
    tests: [`${P}core/asks/tests/integration/daemon/ferret-ask-words.test.ts`],
    via: 'ferretAskRequestOf',
  },
  [`${P}core/ferrets/daemon/lib/registry/delete-warning.ts`]: {
    tests: [`${P}core/ferrets/tests/unit/daemon/registry/delete-warning.test.ts`],
  },
  [`${P}plugins/agenda/daemon/index.ts`]: {
    tests: [`${P}plugins/agenda/tests/unit/daemon/buzz.test.ts`],
    via: 'stopBuzzWords',
  },
  [`${P}plugins/agenda/daemon/lib/buzz-service.ts`]: { tests: [`${P}plugins/agenda/tests/unit/daemon/buzz.test.ts`] },
  [`${P}plugins/browsers/daemon/chrome-question/service.ts`]: {
    tests: [`${P}plugins/browsers/tests/unit/chrome-question/service.test.ts`],
  },
  [`${P}plugins/board/daemon/adapters/day-limit-asks.ts`]: {
    tests: [`${P}plugins/board/tests/integration/board/day-limit-asks.test.ts`],
  },
  [`${P}plugins/board/daemon/adapters/design-asks.ts`]: {
    tests: [`${P}plugins/board/tests/integration/board/design-asks.test.ts`],
  },
  [`${P}plugins/board/daemon/adapters/line-asks.ts`]: {
    tests: [`${P}plugins/board/tests/unit/work/line-asks.test.ts`],
  },
  [`${P}plugins/board/daemon/adapters/pull-notices-asks.ts`]: {
    tests: [`${P}plugins/board/tests/integration/notices/pull-notices.test.ts`],
    via: 'noticesWiring',
  },
  [`${P}plugins/board/daemon/adapters/spec-asks.ts`]: {
    tests: [`${P}plugins/board/tests/integration/board/spec-adapters.test.ts`],
  },
  [`${P}plugins/board/daemon/built-first-wiring.ts`]: {
    tests: [`${P}plugins/board/tests/integration/daemon/built-first.test.ts`],
    via: 'board.built-first:',
  },
  [`${P}plugins/board/daemon/job-result-wiring.ts`]: {
    tests: [`${P}plugins/board/tests/integration/daemon/job-result.test.ts`],
    via: 'board.result:',
  },
  [`${P}plugins/board/daemon/unreviewed-wiring.ts`]: {
    tests: [`${P}plugins/board/tests/integration/daemon/no-review.test.ts`],
    via: 'board.no-review:',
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
  [`${P}plugins/git-accounts/daemon/features/gh-ask/ask.ts`]: {
    tests: [`${P}plugins/git-accounts/tests/unit/gh-ask.test.ts`],
    via: 'gh-ask-world',
  },
  [`${P}plugins/git-accounts/daemon/features/merge-consent/resolver.ts`]: {
    tests: [`${P}plugins/git-accounts/tests/unit/merge-consent.test.ts`],
  },
  [`${P}plugins/git-accounts/daemon/features/signed-out/notices.ts`]: {
    tests: [`${P}plugins/git-accounts/tests/unit/signed-out.test.ts`],
  },
  [`${P}plugins/loops/daemon/lib/items/lead-ended-items.ts`]: {
    tests: [`${P}plugins/loops/tests/unit/rounds-ended-leads.test.ts`],
  },
  [`${P}plugins/loops/daemon/lib/items/stuck-run-items.ts`]: {
    tests: [`${P}plugins/loops/tests/unit/rounds-stuck-items.test.ts`],
  },
  [`${P}plugins/loops/daemon/lib/items/owner-items.ts`]: {
    tests: [`${P}plugins/loops/tests/unit/owner-items.test.ts`],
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
  [`${P}plugins/runtimes/daemon/lib/service/left-key-notice.ts`]: {
    tests: [`${P}plugins/runtimes/tests/unit/lib/left-key.test.ts`],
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
  'packages/core/vault/daemon/lib/inputs/secret-set.ts': {
    tests: ['packages/core/vault/tests/unit/daemon/inputs/notice-words.test.ts'],
  },
  'packages/core/vault/daemon/lib/sign-in-run/runs.ts': {
    tests: ['packages/core/vault/tests/unit/daemon/inputs/notice-words.test.ts'],
  },
  'packages/core/vault/daemon/lib/inputs/service.ts': {
    tests: ['packages/core/vault/tests/unit/daemon/inputs/notice-words.test.ts'],
  },
  'packages/plugins/access/daemon/index.ts': {
    tests: ['packages/plugins/access/tests/integration/daemon/pairing/pair-machine-name.test.ts'],
  },
  'packages/plugins/access/daemon/lib/push/ask-buzz.ts': {
    tests: ['packages/plugins/access/tests/unit/daemon/push/notice-words.test.ts'],
  },
  'packages/plugins/access/daemon/lib/push/owner-value-alert.ts': {
    tests: ['packages/plugins/access/tests/unit/daemon/push/notice-words.test.ts'],
  },
  'packages/plugins/accounts/daemon/accounts.ts': {
    tests: ['packages/plugins/accounts/tests/unit/git-view/git-view.test.ts'],
  },
  'packages/plugins/accounts/daemon/adapters/phone-approval/push.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/phone-approval/notice-words.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/change-password/service.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/change-password/service.test.ts'],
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
  'packages/plugins/accounts/daemon/lib/phone-approval/service.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/phone-approval/notice-words.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/secrets/login-recipes.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/login-recipe-service.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/secure-copy/account-saves.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/secure-copy/account-saves.test.ts'],
  },
  'packages/plugins/access/daemon/lib/pair-asks/service.ts': {
    tests: ['packages/plugins/access/tests/unit/daemon/pair-asks/words.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/sign-in-approval/asks.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/sign-in-tool.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/sign-in-stop/service.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/sign-in-approval/notice-words.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/ssh-keys/asks.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/sign-in-approval/notice-words.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/ssh-keys/grants.ts': {
    tests: ['packages/plugins/accounts/tests/integration/daemon/ssh-end-to-end.test.ts'],
  },
  'packages/plugins/warden/daemon/asks.ts': { tests: ['packages/plugins/warden/tests/unit/dialog-watch.test.ts'] },
  'packages/plugins/warden/daemon/lib/driven-sightings.ts': {
    tests: ['packages/plugins/warden/tests/unit/driven-sightings-words.test.ts'],
  },
  'packages/plugins/warden/daemon/lib/dialog-watch.ts': {
    tests: ['packages/plugins/warden/tests/unit/dialog-watch.test.ts'],
    via: 'dialogNotice',
  },
  'packages/plugins/accounts/daemon/lib/two-factor-agenda.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/two-factor-notice-words.test.ts'],
  },
  'packages/plugins/accounts/daemon/lib/two-factor-seeds.ts': {
    tests: ['packages/plugins/accounts/tests/unit/daemon/two-factor-notice-words.test.ts'],
  },
  'packages/plugins/logins/daemon/lib/health/ask-ahead.ts': {
    tests: ['packages/plugins/logins/tests/unit/health/ask-ahead.test.ts'],
  },
  'packages/plugins/pulls/daemon/features/watch/service.ts': {
    tests: ['packages/plugins/pulls/tests/unit/notice-words.test.ts'],
  },
  'packages/plugins/pulls/daemon/index.ts': {
    tests: ['packages/plugins/pulls/tests/unit/notice-words.test.ts'],
  },
  'packages/plugins/logins/daemon/lib/notices/service.ts': {
    tests: ['packages/plugins/logins/tests/unit/daemon/notices/login-notices-one-off.test.ts'],
  },
};

export const DELEGATES: Readonly<Record<string, Delegates>> = {
  [`${P}plugins/git-accounts/daemon/features/owner-question/owner-question.ts`]: {
    to: `${P}plugins/git-accounts/daemon/features/merge-consent/resolver.ts`,
    reason:
      'puts on the agenda the words its callers make: merge-consent/resolver.ts for a merge, gh-ask/ask.ts for a gh command at Ask me',
  },
  [`${P}plugins/board/daemon/adapters/unreviewed-asks.ts`]: {
    to: `${P}plugins/board/daemon/unreviewed-wiring.ts`,
    reason: 'puts on the agenda the words unreviewed-wiring.ts makes',
  },
  [`${P}plugins/board/daemon/lib/work/built-first-service.ts`]: {
    to: `${P}plugins/board/daemon/built-first-wiring.ts`,
    reason: 'hands the case to its items port; the words are made in built-first-wiring.ts',
  },
  [`${P}plugins/board/daemon/lib/work/day-limit.ts`]: {
    to: `${P}plugins/board/daemon/adapters/day-limit-asks.ts`,
    reason: 'hands the day and what was found to its items port; the item is worded in day-limit-asks.ts',
  },
  [`${P}plugins/board/daemon/lib/work/design-service.ts`]: {
    to: `${P}plugins/board/daemon/adapters/design-asks.ts`,
    reason: 'hands the version to its items port; the words are made for design-asks.ts by design-item.ts',
  },
  [`${P}plugins/board/daemon/lib/work/job-result-service.ts`]: {
    to: `${P}plugins/board/daemon/job-result-wiring.ts`,
    reason: 'hands the case to its items port; the words are made in job-result-wiring.ts',
  },
  [`${P}plugins/board/daemon/lib/work/no-review-service.ts`]: {
    to: `${P}plugins/board/daemon/unreviewed-wiring.ts`,
    reason: 'hands the case to its items port; the words are made in unreviewed-wiring.ts',
  },
  'packages/plugins/warden/daemon/lib/agenda.ts': {
    to: 'packages/plugins/warden/daemon/asks.ts',
    reason: 'the Warden’s agenda port and its types: the card is made by AsksWardenAgenda (asks.ts)',
  },
  'packages/plugins/warden/daemon/lib/sweep.ts': {
    to: 'packages/plugins/warden/daemon/asks.ts',
    reason: 'hands each escalation to the attention port; AsksWardenAgenda (asks.ts) makes the card the owner reads',
  },
  [`${P}core/vault/daemon/adapters/inputs/phone-reach.ts`]: {
    to: `${P}plugins/accounts/daemon/lib/phone-approval/service.ts`,
    reason: 'hands a ferret’s phone approval to Accounts’ provider, which makes the card',
  },
  [`${P}plugins/accounts/daemon/lib/phone-approval/provider.ts`]: {
    to: `${P}plugins/accounts/daemon/lib/phone-approval/service.ts`,
    reason: 'hands the raise to the approval service, which makes the card',
  },
  [`${P}plugins/accounts/daemon/lib/secure-copy/tools.ts`]: {
    to: `${P}plugins/accounts/daemon/lib/secure-copy/account-saves.ts`,
    reason: 'hands a copy-save ask to CopyAccountSaves, which words it',
  },
  [`${P}core/vault/daemon/lib/runtime/tools/input-wait.ts`]: {
    to: `${P}core/vault/daemon/lib/inputs/secret-set.ts`,
    reason:
      'secret_request hands the raise to the input service; the words of a request of many secrets are made in secret-set.ts',
  },
  [`${P}plugins/accounts/daemon/rules.ts`]: {
    to: `${P}plugins/accounts/daemon/lib/sign-in-approval/asks.ts`,
    reason: 'wires SignInApprovalAsks (with the ferret’s name) into every approval; the words are made there',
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
  [`${P}core/asks/daemon/lib/topics/service-parts.ts`]:
    'Asks itself: a part of the topics service (the writer’s kind); it takes a raise, the raising part’s tests check the words',
  [`${P}plugins/agenda/daemon/lib/board-wire.ts`]: 'reads `raisedBy` of a row to draw it; raises nothing',
  [`${P}plugins/terminals/daemon/lib/cgroups/end-first.ts`]:
    'raises a process’s number in the kernel’s end order (/proc/<pid>/oom_score_adj); the owner is told nothing',
};

/** Raisers with no test of their words. EMPTY, and it stays so: a new raiser gets a row of {@link COVERED} with its test instead. */
export const PENDING: Readonly<Record<string, string>> = {};

/** Raisers that cut a text the owner reads with slice or clipText (the scan in `notice-raisers.test.ts`). EMPTY, and it stays so: use `clipAtWord` or `clipLines`. */
export const CUT_PENDING: Readonly<Record<string, string>> = {};
