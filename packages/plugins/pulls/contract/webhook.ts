/**
 * The GitHub webhook (P16): a POKE and nothing more. GitHub says "something moved here"; the watch looks, through its own
 * conditional reads, and reads the truth from GitHub. A delivery's payload is never trusted for state, and the one public
 * route it arrives on grants no authority.
 *
 * Nothing here carries a secret: the per-hook signing secret is a sealed document of this plugin and is never returned.
 */
import { defineSealedDocument } from '@ferretry/core-vault/contract';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { PULLS_CAPS } from './policy.ts';
import { WatchProjectIdSchema } from './watch.ts';
import { GITHUB_LOGIN, GITHUB_REPO_NAME } from './wire.ts';

/**
 * The one public route. The hook id rides in the query (`?h=<hookId>`) because the kernel's public router matches exact
 * literal paths only; GitHub keeps the query of a hook's URL and sends it back unchanged.
 */
export const WEBHOOK_PATH = '/hooks/github';
export const WEBHOOK_ROUTE = `POST ${WEBHOOK_PATH}`;
/** A delivery larger than this is refused unread (GitHub's own cap is 25 MB; a poke needs none of it). */
export const WEBHOOK_BODY_BYTES = 1024 * 1024;
/** The only events a hook is registered for and the only ones that poke. `ping` is answered and pokes nothing. */
export const WEBHOOK_EVENTS = [
  'push',
  'pull_request',
  'check_suite',
  'check_run',
  'workflow_run',
  'status',
  'ping',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** What GitHub is asked to send: `ping` is automatic and is not an event a hook subscribes to. */
export const WEBHOOK_SUBSCRIBED = WEBHOOK_EVENTS.filter(event => event !== 'ping');
/** The scope that lets an account create and delete hooks. A wider consent than the ordinary connect: said so, never silent. */
export const WEBHOOK_SCOPES = ['admin:repo_hook', 'write:repo_hook'] as const;
/** Deliveries remembered for the replay guard, and the rate limit of one hook. */
export const WEBHOOK_REPLAY_MAX = 512;
export const WEBHOOK_RATE = { perWindow: 60, windowMs: 60_000 } as const;
/** A hook id is 128 random bits in hex; it names the secret and the repository, and is itself not a secret. */
export const HookIdSchema = z.string().regex(/^[0-9a-f]{32}$/u);
export type HookId = z.infer<typeof HookIdSchema>;

/** `state/pulls/webhooks/<hookId>` names inside the one sealed document. */
export const WEBHOOK_SECRETS = defineSealedDocument({
  name: 'webhook-secrets',
  path: 'webhook-secrets.json',
  stamped: false,
});

const RepoPart = z.string().regex(GITHUB_REPO_NAME);
const AccountId = z.string().min(1).max(100);

/** One registered hook: which repository of which project, as which account, and where GitHub was told to send. */
export const HookRecordSchema = z.strictObject({
  hookId: HookIdSchema,
  project: WatchProjectIdSchema,
  owner: z.string().regex(GITHUB_LOGIN),
  repo: RepoPart,
  account: AccountId,
  /** GitHub's own number for the hook; absent until GitHub answered the create. */
  githubHookId: z.number().int().positive().optional(),
  /** The address GitHub was last told (so a changed tunnel address is noticed). */
  url: z.string().max(500).optional(),
});
export type HookRecord = z.infer<typeof HookRecordSchema>;

/** A hook that must be removed from GitHub: kept until GitHub says it is gone, so a failure is retried, never forgotten. */
export const RetiringHookSchema = z.strictObject({
  hookId: HookIdSchema,
  owner: z.string().regex(GITHUB_LOGIN),
  repo: RepoPart,
  account: AccountId,
  githubHookId: z.number().int().positive().optional(),
  attempts: z.number().int().min(0).max(1000),
});
export type RetiringHook = z.infer<typeof RetiringHookSchema>;

export const WebhookFileSchema = z.strictObject({
  format: z.literal(1),
  hooks: z.array(HookRecordSchema).max(200),
  retiring: z.array(RetiringHookSchema).max(200),
});
export type WebhookFile = z.infer<typeof WebhookFileSchema>;
export const EMPTY_WEBHOOKS: WebhookFile = { format: 1, hooks: [], retiring: [] };

export const WEBHOOK_STATE = defineState({
  name: 'webhooks',
  path: 'webhooks.json',
  store: 'json',
  format: 1,
  schema: WebhookFileSchema,
  maxBytes: 256 * 1024,
});

// ─── what the routes say ──────────────────────────────────────────────────────────────────────────────────────────

/** Why a repository's switch is where it is, in one word the screen turns into a sentence. */
export const WEBHOOK_STATES = ['off', 'on', 'needs_tunnel', 'needs_scope', 'needs_admin', 'failed'] as const;
export const WebhookRepoStatusSchema = z.strictObject({
  project: WatchProjectIdSchema,
  owner: z.string().regex(GITHUB_LOGIN),
  repo: RepoPart,
  state: z.enum(WEBHOOK_STATES),
  /** One plain sentence: what is true, and what to do. */
  message: z.string().max(300),
});
export type WebhookRepoStatus = z.infer<typeof WebhookRepoStatusSchema>;
/** The repositories of ALL projects together the switches list: five projects of a full 1,000. */
export const MAX_WEBHOOK_REPOS = 5000;
export const WebhookOverviewSchema = z.strictObject({
  /** Whether a public address exists at all. Without one the switch is off with the sentence below. */
  reachable: z.boolean(),
  message: z.string().max(300),
  repos: z.array(WebhookRepoStatusSchema).max(MAX_WEBHOOK_REPOS),
  /** How many repositories (of every project together) came after the {@link MAX_WEBHOOK_REPOS}th and are not listed; absent when all are. */
  notListed: z.number().int().positive().optional(),
});
export type WebhookOverview = z.infer<typeof WebhookOverviewSchema>;

export const WebhookSwitchSchema = z.strictObject({ enabled: z.boolean() });
export type WebhookSwitch = z.infer<typeof WebhookSwitchSchema>;

export const NO_TUNNEL_SENTENCE = 'Instant updates need the tunnel on; polling still works.';

/** The audit word of a switch (ids only). */
export const WEBHOOK_AUDIT = { switched: 'pulls.webhook.switched' } as const;

// ─── the routes' declarations (the manifest files them; a manifest imports contracts only) ───────────────────────

export const WEBHOOK_GUARD = {
  none: 'repository names and one sentence; never a secret, a hook address or a token',
} as const;
export const WEBHOOK_READ_OPTIONS = {
  minimum: 'operator',
  caller: 'person',
  capability: PULLS_CAPS.read,
  noStore: true,
  audit: { skip: 'a read of which repositories have instant updates on; nothing is changed' },
  guard: WEBHOOK_GUARD,
} as const;
