/**
 * What the Updates & models panel does and says, apart from drawing it: pressing Refresh, and the words for the last read.
 * Pure over a client, so a test hands in its own.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type FeedView, FeedViewSchema } from '../../contract/index.ts';

/** Only the ids of the logins list: the panel reads nothing else of it, and owns no copy of Logins' wire. */
const LoginIdsSchema = z.object({ logins: z.array(z.object({ id: z.string().min(1) })) });

const REFRESH = 'POST /v1/feed/refresh' as const;
const CATALOG = 'POST /v1/models/refresh' as const;
const LOGINS = 'GET /v1/logins' as const;
const FORCE = 'POST /v1/logins/:loginId/model-list/force' as const;

export interface RefreshOutcome {
  readonly view: FeedView;
  /** How many logins' own keyed lists were read again (only where this caller may configure the machine). */
  readonly keyedRead: number;
}

/**
 * Refresh: the feed (`fleet.use`, which any caller on the panel holds), the published catalog's curated facts (the same
 * `fleet.use` read `fy login models refresh` makes), and, where `mayConfigure`, the existing forced read of each login's
 * own list (`fleet.configure`, held to its own cooldown by the daemon). A keyed read that fails is not the Refresh failing:
 * the feed's answer is the one shown.
 */
export async function refreshAll(client: Pick<PluginClient, 'call'>, mayConfigure: boolean): Promise<RefreshOutcome> {
  const view = FeedViewSchema.parse(await client.call(REFRESH));
  await Promise.resolve(client.call(CATALOG, { quiet: true })).catch(() => undefined);
  if (!mayConfigure) return { view, keyedRead: 0 };
  let keyedRead = 0;
  try {
    const ids = LoginIdsSchema.parse(await client.call(LOGINS, { quiet: true })).logins.map(login => login.id);
    for (const loginId of ids) {
      try {
        await client.call(FORCE, { params: { loginId }, body: {}, quiet: true });
        keyedRead += 1;
      } catch {
        // One login that cannot list (or is cooling) leaves the others unaffected.
      }
    }
  } catch {
    // No logins list: nothing keyed to read.
  }
  return { view, keyedRead };
}

/** "3 min ago", "2 h ago": the daemon's own words are used for the sentences; this one is the age on the row. */
export function ageWords(fromMs: number, nowMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - fromMs) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${String(hours)} h ago`;
  return `${String(Math.floor(hours / 24))} days ago`;
}

export type FeedTone = 'ok' | 'warn' | 'pend';

/** The badge by the feed's state: what a person should take from it at a glance. */
export function feedBadge(view: FeedView): { readonly tone: FeedTone; readonly text: string } {
  const outcome = view.status.last?.outcome;
  if (outcome === 'not-set-up') return { tone: 'pend', text: 'Not set up' };
  if (view.status.state === 'fresh') return { tone: 'ok', text: 'Following' };
  if (view.status.state === 'stale') return { tone: 'warn', text: 'Old' };
  return { tone: 'pend', text: 'Nothing held' };
}

/** The one line that says what the last read did, for a read that was refused or could not reach the origin. */
export function problemSentence(view: FeedView): string | undefined {
  const last = view.status.last;
  return last !== undefined && last.outcome !== 'updated' && last.outcome !== 'unchanged' ? last.sentence : undefined;
}
