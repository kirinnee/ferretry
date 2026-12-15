/**
 * A scripted daemon for the accounts screen: the four routes of `git-accounts`, answered with FAKE data, recording every
 * call. The device flow answers what the daemon would: `pending`, then whatever `polls` says, in order.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type {
  BackupRestoreAnswer,
  BackupRestoreOffer,
  BackupStatus,
  GitAccount,
  GitDeviceFlowStatus,
  GitProjectKeysAnswer,
} from '../../contract/index.ts';

export const FAKE_USER_CODE = 'WDJB-MJHT';
const FLOW_ID = 'flow_0123456789abcdef';
export const EXPIRES = '2026-11-19T08:15:00.000Z';
export const NOW = Date.parse('2026-11-19T08:00:00.000Z');

export const octo: GitAccount = {
  id: 'github-4242',
  provider: 'github',
  host: 'github.com',
  hostUserId: '4242',
  login: 'octo-fake',
  name: 'Octo Fake',
  avatarUrl: 'https://avatars.example/u/4242',
  scopes: ['read:user', 'repo'],
  keys: {
    signing: { hostKeyId: '12', title: 'Ferretry laptop' },
  },
  createdAt: '2026-11-01T10:00:00.000Z',
};
export const hubot: GitAccount = {
  id: 'github-777',
  provider: 'github',
  host: 'github.com',
  hostUserId: '777',
  login: 'hubot-fake',
  scopes: ['read:user'],
  keys: {},
  createdAt: '2026-11-10T10:00:00.000Z',
};

export interface Call {
  readonly route: string;
  readonly init: { params?: Record<string, string>; body?: unknown; quiet?: boolean } | undefined;
}

export interface ScriptOptions {
  accounts?: GitAccount[];
  /** What each poll answers, in order; the last repeats. */
  polls?: GitDeviceFlowStatus[];
  /** What happens when the flow is `done`: this account is added. */
  connects?: GitAccount;
  verificationUri?: string;
  /** A route that throws this. */
  failures?: Record<string, unknown>;
  keysLeftOnProvider?: string[];
  gpgUploadsToCheck?: string[];
  /** What the backup routes answer (the default is off for the account's own login, with no backup found). */
  backup?: BackupStatus;
  offers?: BackupRestoreOffer;
  restored?: BackupRestoreAnswer;
  /** The sentence a switch answers when GitHub refuses to make the repository. */
  refuseBackup?: string;
  /** What `GET /v1/git-accounts/project-keys` answers (the default is none). */
  projectKeys?: GitProjectKeysAnswer;
  /**
   * Per-action confirmation: a poll nobody pressed for is refused for want of the passkey step-up (403
   * `grant_step_up_required`), as the daemon client answers an unattended read once the proof is spent; a poll sent
   * with `quiet: false` is the person's press, so the step-up runs and the poll is answered.
   */
  pollNeedsPress?: boolean;
  /** The list answers this many reads, then fails (the re-read after a connection). */
  listReadsBeforeFailing?: number;
  /** This many pressed polls are still refused (a cancelled passkey prompt) before one is answered. */
  cancelledPresses?: number;
  /** A pressed poll waits for this before it answers (a press still in flight). */
  pressedGate?: Promise<void>;
  /** A pressed poll fails with this, after the gate. */
  pressedFailure?: unknown;
  /** What each token connect answers, in order (the last repeats): a refusal to throw, or the account it files. */
  tokenResults?: Array<{ readonly fail: unknown } | { readonly connects: GitAccount }>;
}

export const stepUpRefusal = () => Object.assign(new Error('step up'), { status: 403, code: 'grant_step_up_required' });

export function scriptedGithub(options: ScriptOptions = {}) {
  const accounts = [...(options.accounts ?? [])];
  const polls = options.polls ?? [{ status: 'pending', interval: 1 }];
  let polled = 0;
  let tokensTried = 0;
  let listReads = 0;
  let cancelled = options.cancelledPresses ?? 0;
  const calls: Call[] = [];
  const client = {
    call: async (route: string, init?: Call['init']) => {
      calls.push({ route, init });
      const failure = options.failures?.[route];
      if (failure !== undefined) throw failure;
      if (route === 'GET /v1/git-accounts') {
        if (options.listReadsBeforeFailing !== undefined) {
          if (listReads >= options.listReadsBeforeFailing) throw new Error('list gone');
          listReads += 1;
        }
        return structuredClone(accounts);
      }
      if (route === 'POST /v1/git-accounts/:provider/token') {
        const results = options.tokenResults ?? [];
        const result = results[Math.min(tokensTried, results.length - 1)];
        tokensTried += 1;
        if (result === undefined) throw new Error('no scripted token answer');
        if ('fail' in result) throw result.fail;
        const at = accounts.findIndex(each => each.id === result.connects.id);
        if (at >= 0) accounts.splice(at, 1);
        accounts.push(result.connects);
        return {
          accountId: result.connects.id,
          login: result.connects.login,
          scopes: result.connects.scopes,
          replaced: at >= 0,
        };
      }
      if (route === 'GET /v1/git-accounts/project-keys')
        return structuredClone(options.projectKeys ?? { keys: [], pending: [], problems: [] });
      if (route === 'POST /v1/git-accounts/:provider/device')
        return {
          flowId: FLOW_ID,
          provider: 'github',
          userCode: FAKE_USER_CODE,
          verificationUri: options.verificationUri ?? 'https://github.com/login/device',
          expiresAt: EXPIRES,
          interval: 1,
        };
      if (route === 'GET /v1/git-accounts/:provider/device/:flowId') {
        const pressed = init?.quiet === false;
        if (options.pollNeedsPress === true && !pressed) throw stepUpRefusal();
        if (pressed) {
          await options.pressedGate;
          if (options.pressedFailure !== undefined) throw options.pressedFailure;
          if (cancelled > 0) {
            cancelled -= 1;
            throw stepUpRefusal();
          }
        }
        const status = polls[Math.min(polled, polls.length - 1)] as GitDeviceFlowStatus;
        polled += 1;
        if (status.status === 'done' && options.connects !== undefined) accounts.push(options.connects);
        return status;
      }
      if (route === 'DELETE /v1/git-accounts/:id') {
        const at = accounts.findIndex(each => each.id === init?.params?.id);
        const gone = at >= 0 ? accounts[at] : undefined;
        if (at >= 0) accounts.splice(at, 1);
        return {
          id: init?.params?.id,
          removed: true,
          keysLeftOnProvider: options.keysLeftOnProvider ?? [],
          gpgUploadsToCheck: options.gpgUploadsToCheck ?? [],
          revokeAt:
            gone?.connectedBy === 'token'
              ? 'https://github.com/settings/tokens'
              : 'https://github.com/settings/applications',
          ...(gone?.connectedBy === undefined ? {} : { connectedBy: gone.connectedBy }),
        };
      }
      if (route === 'POST /v1/git-accounts/:id/keys') {
        const account = accounts.find(each => each.id === init?.params?.id);
        if (account === undefined) throw new Error('no synthetic account');
        const format = 'gpg';
        const fingerprint = 'A'.repeat(40);
        account.keys.signing = {
          title: 'Ferretry test',
          format,
          source: 'generated',
          openpgpFingerprint: fingerprint,
        };
        return {
          format,
          fingerprint,
          registered: ['signing'],
          source: 'generated',
          publicKey: 'synthetic public block',
        };
      }
      if (route === 'DELETE /v1/git-accounts/:id/keys/:purpose') {
        const account = accounts.find(each => each.id === init?.params?.id);
        if (account === undefined) throw new Error('no synthetic account');
        delete account.keys.signing;
        return { id: account.id, purpose: 'signing', removed: true };
      }
      if (route === 'GET /v1/git-accounts/:id/backup') {
        const account = accounts.find(each => each.id === init?.params?.id);
        return structuredClone(
          options.backup ?? {
            account: init?.params?.id,
            targets: [
              {
                owner: account?.login ?? 'x',
                kind: 'user',
                enabled: false,
                repo: `${account?.login ?? 'x'}/ferretry-backup`,
                projects: 0,
              },
            ],
          },
        );
      }
      if (route === 'PUT /v1/git-accounts/:id/backup/:owner') {
        const enabled = (init as unknown as { body: { enabled: boolean } }).body.enabled;
        const owner = String(init?.params?.owner);
        const base = options.backup?.targets.find(each => each.owner === owner) ?? {
          owner,
          kind: 'user',
          repo: `${owner}/ferretry-backup`,
          projects: 0,
        };
        const target = {
          ...base,
          enabled,
          ...(options.refuseBackup === undefined ? {} : { refused: options.refuseBackup, enabled: false }),
        };
        options.backup = { account: String(init?.params?.id), targets: [target] } as never;
        return {
          target,
          said:
            options.refuseBackup ??
            (enabled
              ? `Backup is on. Ferretry keeps ${owner}/ferretry-backup private and up to date.`
              : 'Backup is off. The repository on GitHub is left as it is.'),
        };
      }
      if (route === 'GET /v1/git-accounts/:id/backup/restore')
        return structuredClone(options.offers ?? { account: init?.params?.id, offers: [] });
      if (route === 'POST /v1/git-accounts/:id/backup/restore')
        return structuredClone(options.restored ?? { restored: [], skipped: [] });
      throw new Error(`unexpected ${route}`);
    },
  } as unknown as Pick<PluginClient, 'call'>;
  return { client, calls, accounts };
}
