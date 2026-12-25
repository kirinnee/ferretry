/** Fake standing sign-in rules for tests and screenshots: every one is parsed by the protocol's own schema. */

import {
  type Place,
  type SignInRuleList,
  SignInRuleListSchema,
  type SignInRuleStaged,
  SignInRuleStagedSchema,
  type SignInRuleView,
  SignInRuleViewSchema,
  signInRuleWords,
} from '../../../contract/routes/index.ts';

export const RULE_ID = `sr_${'a'.repeat(24)}`;
const RULE_ID_2 = `sr_${'b'.repeat(24)}`;
export const STAGE_ID = `srs_${'c'.repeat(24)}` as const;
export const SITE_SIGN_IN = 'si_0000000000000001';
const SUDO_SIGN_IN = 'si_0000000000000003';
const CREATED = '2026-10-30T09:00:00.000Z';
/** A rule's end is 30 days from the real clock, so narrowing it by "N days" read against that clock never outruns a fixed date. */
const EXPIRES = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
const STAGE_EXPIRES = '2026-11-01T10:00:00.000Z';

export const sitePlace: Place = { kind: 'site', domains: ['github.com'], match: [] };
export const sudoPlace: Place = { kind: 'terminal', tool: 'sudo', host: 'kirin-box' };

const usage = { count: 0 };
const device = { deviceId: 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA', device: 'Kirin’s phone' };

/**
 * The usual hand-made rule of the UI's tests: sudo on a box (the password only, root). Since W1-12b only sudo, su and
 * doas have a rule made by hand; `pageRule` below is what the account switch's record looks like, for the cases that
 * show it read-only. Its `signIn` is {@link SITE_SIGN_IN}: the fake daemon never checks an id against a place.
 */
export const handRule = (extra: Partial<SignInRuleView> = {}): SignInRuleView =>
  SignInRuleViewSchema.parse({
    id: RULE_ID,
    revision: 1,
    signIn: SITE_SIGN_IN,
    account: { id: 'SUDO_BOX', label: 'kirin' },
    username: 'kirin',
    place: sudoPlace,
    fields: ['password'],
    totp: false,
    scope: { kind: 'any' },
    createdAt: CREATED,
    expiresAt: EXPIRES,
    status: 'active',
    usage,
    flags: ['root'],
    approvedWith: device,
    ...extra,
  });

/** An account switch's record: a website sign-in's rule, which the app only shows (the switch owns it). */
export const pageRule = (extra: Partial<SignInRuleView> = {}): SignInRuleView =>
  SignInRuleViewSchema.parse({
    id: RULE_ID,
    revision: 1,
    signIn: SITE_SIGN_IN,
    account: { id: 'GITHUB_WORK', label: 'github work' },
    username: 'kirin@atomi.cloud',
    place: sitePlace,
    fields: ['username', 'password'],
    totp: false,
    scope: { kind: 'any' },
    createdAt: CREATED,
    expiresAt: EXPIRES,
    status: 'active',
    usage,
    flags: [],
    approvedWith: device,
    ...extra,
  });

export const CODE_KEY = 'Authenticator key';

export const CODE_RULE_ID = `sr_${'e'.repeat(24)}`;
const CODE_SIGN_IN = 'si_0000000000000002';

/** A different sign-in from the page rule's (one rule per sign-in), with one of its five uses spent. */
export const codeRule = (): SignInRuleView =>
  pageRule({
    id: CODE_RULE_ID,
    signIn: CODE_SIGN_IN,
    account: { id: 'GITLAB_WORK', label: 'gitlab work' },
    place: { kind: 'site', domains: ['gitlab.com'], match: [] },
    usage: { count: 1, lastUsedAt: '2026-10-31T09:00:00.000Z' },
    fields: ['username', 'password', 'totp'],
    totp: true,
    codeKey: CODE_KEY,
    flags: ['one-factor'],
    uses: 5,
    remaining: 4,
  });

export const terminalRule = (extra: Partial<SignInRuleView> = {}): SignInRuleView =>
  SignInRuleViewSchema.parse({
    id: RULE_ID_2,
    revision: 1,
    signIn: SUDO_SIGN_IN,
    account: { id: 'SUDO_BOX', label: 'kirin' },
    username: 'kirin',
    place: sudoPlace,
    fields: ['password'],
    totp: false,
    scope: { kind: 'any' },
    createdAt: CREATED,
    expiresAt: '2026-11-02T09:00:00.000Z',
    status: 'active',
    usage,
    flags: ['root'],
    approvedWith: device,
    ...extra,
  });

export const suspendedRule = (): SignInRuleView =>
  handRule({ status: 'suspended', suspended: { at: '2026-10-31T09:00:00.000Z', because: 'place-changed' } });

/** What the daemon resolves for a stage's words that the stage itself does not carry: the username and the pinned 2FA key. */
export interface StageWordFacts {
  readonly username?: string;
  readonly codeKey?: string;
}

/**
 * A stage as the daemon makes it: its `does` and `rows` are the protocol's own `signInRuleWords` of the same fields, so
 * they end with when the rule stops and how many uses it has. A test that wants odd words passes `does` or `rows`.
 */
export const stagedRule = (extra: Partial<SignInRuleStaged> = {}, facts: StageWordFacts = {}): SignInRuleStaged => {
  const base = {
    stage: STAGE_ID,
    rule: RULE_ID,
    revision: 1,
    signIn: SITE_SIGN_IN,
    account: { id: 'GITHUB_WORK', label: 'github work' },
    place: sitePlace,
    fields: ['password'],
    totp: false,
    root: false,
    autoRecipe: false,
    scope: { kind: 'any' },
    expiresAt: EXPIRES,
    stageExpiresAt: STAGE_EXPIRES,
    ...extra,
  } as const;
  const username = facts.username ?? (base.place.kind === 'site' ? 'kirin@atomi.cloud' : undefined);
  const codeKey = facts.codeKey ?? ((base.fields as readonly string[]).includes('totp') ? CODE_KEY : undefined);
  const words = signInRuleWords({
    ...base,
    ...(username === undefined ? {} : { username }),
    ...(codeKey === undefined ? {} : { codeKey }),
  });
  return SignInRuleStagedSchema.parse({ ...base, does: extra.does ?? words.does, rows: extra.rows ?? words.rows });
};

/** A terminal stage lasts a day, the most a daemon stages for sudo without a longer pick, and never past 7. */
export const machineStage = (
  extra: Partial<SignInRuleStaged> = {},
  facts: StageWordFacts = { username: 'kirin' },
): SignInRuleStaged =>
  stagedRule(
    {
      signIn: SUDO_SIGN_IN,
      account: { id: 'SUDO_BOX', label: 'kirin' },
      place: sudoPlace,
      fields: ['password'],
      root: true,
      expiresAt: '2026-11-02T09:55:00.000Z',
      machine: { askedAt: '2026-11-01T09:55:00.000Z' },
      ...extra,
    },
    facts,
  );

export const ruleList = (extra: Partial<SignInRuleList> = {}): SignInRuleList =>
  SignInRuleListSchema.parse({ health: 'ok', rules: [], stages: [], ...extra });
