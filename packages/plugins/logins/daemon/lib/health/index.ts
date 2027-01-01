import type { DaemonContext } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { LoginChanged, type LoginId } from '../../../contract/index.ts';
import type manifest from '../../../manifest.ts';
import type { CredentialEntry, FleetCredentialCatalog } from '../credentials/credentials-service.ts';
import type { CredentialStatusService, RenewOutcome } from '../credentials/credential-status.ts';
import {
  type HealthLogin,
  type HealthReading,
  type RenewalGroup,
  HEALTH_INTERVAL_MS,
  LoginHealth,
  type LoginHealthPorts,
} from './health.ts';
import { isKind } from '../shared/harness.ts';
import { liveFerretsOn } from './live-ferrets.ts';
import { CODEX_LIFE_FALLBACK_MS } from './renewal.ts';
import { RefreshLeases } from './refresh-leases.ts';

/** What Logins' `build` hands a module: its needs, uses, kernel ports and hooks. */
export type LoginsDaemonContext = DaemonContext<typeof manifest>;

/** The kernel jobs. */
const LOGIN_HEALTH_JOB = 'logins.health';
const LOGIN_HEALTH_FIRST_JOB = 'logins.health-first';

/** The services `build` made, which the health job reads through: nothing here is a new authority. */
export interface HealthDeps {
  readonly catalog: Pick<FleetCredentialCatalog, 'entries' | 'entry'>;
  readonly status: Pick<CredentialStatusService, 'healthRead' | 'hostClaudeHealth'>;
  /** Renews one login with its harness's own command, to its end, and says what it came to (`renewAhead`): shares the per-credential lock. */
  readonly renew: (id: string, signal: AbortSignal, canStart?: () => boolean) => Promise<RenewOutcome>;
  /** Drops the kept logins list, so the next read shows the counter and ended level just stored. */
  readonly forgetLists: () => void;
  /** Where the counter and ended level are kept (an adapter over the kernel's state port, built by `build`). */
  readonly store: LoginHealthPorts['store'];
  /** The groups that follow the agent logins in the same pass (tools, MCP servers): none yet. */
  readonly groups?: readonly RenewalGroup[];
}

/** What the job leaves for the rest of Logins to hold on to. */
export interface RegisteredHealth {
  readonly health: LoginHealth;
  readonly leases: RefreshLeases;
}

const ownedStore = (entry: CredentialEntry): boolean =>
  entry.resolution.store === 'ferretry' && !('unavailable' in entry.resolution);

/** A Claude login kept in the terminal's own folder: looked at (read only, for the mark), never owned. */
const terminalClaudeStore = (entry: CredentialEntry): boolean =>
  entry.resolution.store === 'host' && isKind(entry.resolution.harness, 'claude');

/**
 * Registers THE refresher loop (`logins.health`: every minute, on the housekeeping lane, 45 s per pass — one loop, never a
 * second) and a first pass shortly after start, and builds the service Logins' rows, its kinds' hint door and its Codex
 * launch hook share. It renews agent logins ahead of their expiry; Tools (part B) and MCP servers join as later `groups`.
 */
export function registerHealth(context: LoginsDaemonContext, deps: HealthDeps): RegisteredHealth {
  const { kernel, uses } = context;
  const { clock, events, jobs, log } = kernel;
  const leases = new RefreshLeases(clock);
  const ferrets = () => uses.ferrets.current();

  const entryOf = async (id: string): Promise<CredentialEntry | undefined> => {
    try {
      return await deps.catalog.entry(id);
    } catch {
      return undefined;
    }
  };

  const health = new LoginHealth(
    {
      logins: async (): Promise<readonly HealthLogin[]> =>
        (await deps.catalog.entries()).entries
          .filter(ownedStore)
          .map(entry => ({ id: entry.id, harness: entry.resolution.harness })),
      terminal: {
        logins: async (): Promise<readonly HealthLogin[]> =>
          (await deps.catalog.entries()).entries
            .filter(terminalClaudeStore)
            .map(entry => ({ id: entry.id, harness: entry.resolution.harness })),
        // On a Mac the real sign-in is in the keychain and an old file can lie beside it: the file proves nothing there.
        look: async () =>
          kernel.selfCounters.platform === 'darwin' ? { kind: 'unseen' } : await deps.status.hostClaudeHealth(),
      },
      read: async (id): Promise<HealthReading | undefined> => {
        const entry = await entryOf(id);
        if (entry === undefined) return undefined;
        const { view, local } = await deps.status.healthRead({ id, resolution: entry.resolution });
        const { status } = view;
        const codex = local?.codex?.state === 'tokens' ? local.codex : undefined;
        const lastRefreshAt = codex?.lastRefreshAt;
        // When its access token expires: Codex's `exp` (else Codex's own 8-day rule from `last_refresh`); Claude's `expiresAt`.
        const expiresAt =
          codex !== undefined
            ? (codex.accessExpiresAt ??
              (lastRefreshAt === undefined ? undefined : lastRefreshAt + CODEX_LIFE_FALLBACK_MS))
            : local?.shape.kind === 'tokens'
              ? local.shape.expiresAt
              : undefined;
        const observation =
          status.ended !== undefined
            ? ({ kind: 'ended', reason: status.ended } as const)
            : // A file that could not be read, or a login nobody signed in, condemns and restores nothing.
              status.word === 'needs_sign_in' || status.reason === 'credential_unreadable'
              ? ({ kind: 'unknown' } as const)
              : ({ kind: 'alive' } as const);
        // Claude: its file still holds a renewal token (the harness renews it itself on next use). The flag only; never the token.
        const holdsRenewal = codex === undefined && local?.shape.kind === 'tokens' && local.shape.hasRefresh;
        // A sign-in the provider refused is not "renews itself", whatever its file holds.
        const refused = holdsRenewal && status.word === 'needs_sign_in' && status.ended === undefined;
        const renewable = holdsRenewal && status.word !== 'needs_sign_in';
        return {
          observation,
          ...(renewable ? { renewable } : {}),
          ...(refused ? { refused } : {}),
          ...(lastRefreshAt === undefined ? {} : { lastRefreshAt }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        };
      },
      liveFerrets: async (id, except) => {
        const api = ferrets();
        if (api === undefined) return undefined;
        return await liveFerretsOn(api, id, except);
      },
      // Not `entryOf`: a catalog that throws is "could not look it up", which the door refuses, never "no such login".
      // `entry` itself throws for an unknown id, so the list is searched: only a real failure throws here.
      find: async id => {
        const entry = (await deps.catalog.entries()).entries.find(candidate => candidate.id === id);
        return entry === undefined
          ? undefined
          : { id: entry.id, harness: entry.resolution.harness, owned: ownedStore(entry) };
      },
      refresh: (id, signal, canStart) => deps.renew(id, signal, canStart),
      marks: {
        ended: async (loginId, signIn, reason) => {
          await ferrets()?.markLoginEnded?.(loginId, signIn, reason);
        },
        restored: async (loginId, signIn) => {
          await ferrets()?.markLoginRestored?.(loginId, signIn);
        },
      },
      store: deps.store,
      changed: id => {
        deps.forgetLists();
        events.publish(LoginChanged, { loginId: id as LoginId, change: 'status' });
      },
      warn: (message, fields) => log.warn(message, fields),
    },
    { clock, leases, ...(deps.groups === undefined ? {} : { groups: deps.groups }) },
  );

  jobs.add({
    id: LOGIN_HEALTH_JOB,
    schedule: { every: milliseconds(HEALTH_INTERVAL_MS) },
    lane: 'worker',
    run: async signal => {
      await health.pass(signal);
    },
  });
  // A login that ended while the daemon was down is seen soon after start, not a whole interval later.
  jobs.add({
    id: LOGIN_HEALTH_FIRST_JOB,
    schedule: { onceAfterStart: true, delay: milliseconds(20_000) },
    lane: 'worker',
    run: async signal => {
      await health.pass(signal);
    },
  });
  // The saved ended levels go to Ferrets now, before the first pass (+20 s) reads any file.
  void health.reassertEnded().catch(() => undefined);
  return { health, leases };
}
