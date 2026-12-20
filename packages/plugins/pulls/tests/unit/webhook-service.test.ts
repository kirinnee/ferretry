import { describe, expect, test } from 'bun:test';
import type { Log, StatePort } from '@ferretry/kernel/contract';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import type { GitAccount } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { PULLS_CODES, type WebhookFile } from '../../contract/index.ts';
import type { WriteOutcome } from '../../daemon/adapters/github/client.ts';
import { WebhookService } from '../../daemon/features/webhook/service.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const project = {
  id: P1,
  name: 'widgets',
  path: '/work/widgets',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-1'],
  repos: [{ path: '.', provider: 'github', remote: 'https://github.com/octo/widgets' }],
} as unknown as ProjectInfo;
const account = (scopes: string[]) => ({ id: 'github-1', login: 'octo', scopes }) as unknown as GitAccount;

interface Call {
  method?: string;
  path: string;
  body?: unknown;
}

function world(
  over: { scopes?: string[]; origin?: string | undefined; reply?: (call: Call) => WriteOutcome; remote?: string } = {},
) {
  let file: WebhookFile | undefined;
  const state = {
    read: async () => ({ ok: true, value: file }),
    write: async (_def: unknown, value: WebhookFile) => {
      file = value;
    },
  } as unknown as StatePort;
  const secrets = new Map<string, string>();
  const sealed = {
    put: async (name: string, value: string) => {
      secrets.set(name, value);
    },
    get: async (name: string) => secrets.get(name),
    delete: async (name: string) => secrets.delete(name),
  } as unknown as SealedDocumentHandle;
  const calls: Call[] = [];
  let n = 0;
  let origin = 'origin' in over ? over.origin : 'https://t1.example.net';
  let listed: readonly ProjectInfo[] | undefined;
  const service = new WebhookService({
    state,
    sealed,
    github: {
      write: async (_account: unknown, _resource: unknown, call: Call) => {
        calls.push(call);
        return (
          over.reply?.(call) ?? {
            kind: 'answered',
            status: call.method === 'DELETE' ? 204 : call.method === 'PATCH' ? 200 : 201,
            body: { id: 777 },
            paused: undefined,
          }
        );
      },
    } as never,
    projects: async () =>
      listed ?? [
        over.remote === undefined
          ? project
          : { ...project, repos: [{ path: '.', provider: 'github' as const, remote: over.remote }] },
      ],
    accounts: async () => [account(over.scopes ?? ['repo', 'admin:repo_hook'])],
    tunnelOrigin: () => origin,
    randomHex: bytes => {
      n += 1;
      return String(n).padStart(bytes * 2, '0');
    },
    log: { warn() {}, info() {}, error() {}, debug() {} } as unknown as Log,
  });
  return {
    service,
    calls,
    secrets,
    file: () => file,
    list: (next: readonly ProjectInfo[]) => {
      listed = next;
    },
    setOrigin: (next: string | undefined) => {
      origin = next;
    },
  };
}

describe('webhook registration', () => {
  test('on: creates the hook with a sealed secret, our events and the tunnel address; records GitHub’s id', async () => {
    const w = world();
    const status = await w.service.enable(P1, 'octo', 'widgets');
    expect(status.state).toBe('on');
    const [call] = w.calls;
    expect(call?.path).toBe('/repos/octo/widgets/hooks');
    const body = call?.body as { events: string[]; config: { url: string; secret: string; content_type: string } };
    expect(body.events).toEqual(['push', 'pull_request', 'check_suite', 'check_run', 'workflow_run', 'status']);
    expect(body.config.url).toMatch(/^https:\/\/t1\.example\.net\/hooks\/github\?h=[0-9a-f]{32}$/u);
    expect(body.config.secret).toHaveLength(64);
    expect([...w.secrets.values()]).toEqual([body.config.secret]);
    expect(w.file()?.hooks[0]?.githubHookId).toBe(777);
    // The answer and the stored record never carry the secret.
    expect(JSON.stringify(status) + JSON.stringify(w.file())).not.toContain(body.config.secret);
  });

  test('no tunnel: switched off with one sentence, and GitHub is not asked', async () => {
    const w = world({ origin: undefined });
    const status = await w.service.enable(P1, 'octo', 'widgets');
    expect(status.state).toBe('needs_tunnel');
    expect(status.message).toBe('Instant updates need the tunnel on; polling still works.');
    expect(w.calls).toEqual([]);
  });

  test('scope missing: says so and asks for nothing', async () => {
    const w = world({ scopes: ['repo'] });
    const status = await w.service.enable(P1, 'octo', 'widgets');
    expect(status.state).toBe('needs_scope');
    expect(status.message).toContain('wider consent');
    expect(w.calls).toEqual([]);
    expect(w.secrets.size).toBe(0);
  });

  test('not a repo admin (403): says so and keeps no half-made record or secret', async () => {
    const w = world({ reply: () => ({ kind: 'answered', status: 403, body: {}, paused: undefined }) });
    const status = await w.service.enable(P1, 'octo', 'widgets');
    expect(status.state).toBe('needs_admin');
    expect(w.file()?.hooks).toEqual([]);
    expect(w.secrets.size).toBe(0);
  });

  test('a repository that is not the project’s is refused without a call', async () => {
    const w = world();
    expect((await w.service.enable(P1, 'octo', 'other')).state).toBe('off');
    expect(w.calls).toEqual([]);
  });

  test('a changed tunnel address updates the hook URL (and keeps the secret)', async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    w.setOrigin('https://t2.example.net');
    await w.service.drain();
    const patch = w.calls.find(call => call.method === 'PATCH');
    expect(patch?.path).toBe('/repos/octo/widgets/hooks/777');
    expect((patch?.body as { config: { url: string } } | undefined)?.config.url).toStartWith(
      'https://t2.example.net/hooks/github?h=',
    );
    expect(w.file()?.hooks[0]?.url).toStartWith('https://t2.example.net/');
    const before = w.calls.length;
    await w.service.drain();
    expect(w.calls.length).toBe(before);
  });

  test('off: the hook is deleted on GitHub and the secret and record go', async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    await w.service.disable(P1, 'octo', 'widgets');
    expect(w.calls.at(-1)).toEqual({ method: 'DELETE', path: '/repos/octo/widgets/hooks/777' });
    expect(w.file()?.hooks).toEqual([]);
    expect(w.file()?.retiring).toEqual([]);
    expect(w.secrets.size).toBe(0);
  });

  test('retire on project delete: a failed delete is kept and retried until GitHub says it is gone', async () => {
    let failing = true;
    const w = world({
      reply: call =>
        call.method === 'DELETE' && failing
          ? { kind: 'unknown' }
          : { kind: 'answered', status: call.method === 'DELETE' ? 204 : 201, body: { id: 777 }, paused: undefined },
    });
    await w.service.enable(P1, 'octo', 'widgets');
    await w.service.retireWhere(hook => hook.project === P1);
    expect(w.file()?.hooks).toEqual([]);
    expect(w.file()?.retiring).toHaveLength(1);
    expect(w.secrets.size).toBe(0);
    failing = false;
    await w.service.drain();
    expect(w.file()?.retiring).toEqual([]);
  });

  test('a delete the account cannot carry yet (refused) is kept and retried, and dropped only after a day of tries', async () => {
    const w = world({
      reply: call =>
        call.method === 'DELETE'
          ? { kind: 'unsent', failure: { code: PULLS_CODES.refused, message: 'gone' } }
          : { kind: 'answered', status: 201, body: { id: 777 }, paused: undefined },
    });
    await w.service.enable(P1, 'octo', 'widgets');
    await w.service.retireWhere(hook => hook.project === P1);
    expect(w.file()?.retiring).toHaveLength(1);
    for (let i = 0; i < 719; i += 1) await w.service.drain();
    expect(w.file()?.retiring).toHaveLength(1);
    await w.service.drain();
    await w.service.drain();
    expect(w.file()?.retiring).toEqual([]);
  });

  test('a repository that left its project takes its hook down, and a repository still there keeps it', async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    await w.service.retireUnlisted();
    expect(w.file()?.hooks).toHaveLength(1);
    expect(w.calls.some(call => call.method === 'DELETE')).toBe(false);
    w.list([{ ...project, repos: [{ path: 'other', provider: 'github', remote: 'https://github.com/octo/other' }] }]);
    await w.service.retireUnlisted();
    expect(w.file()?.hooks).toEqual([]);
    expect(w.calls.at(-1)).toEqual({ method: 'DELETE', path: '/repos/octo/widgets/hooks/777' });
    expect(w.secrets.size).toBe(0);
  });

  test('a repository present with no readable remote keeps its project’s hooks: it may be the one they belong to', async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    w.list([
      {
        ...project,
        repos: [{ path: '.' }, { path: 'other', provider: 'github', remote: 'https://github.com/octo/other' }],
      },
    ]);
    await w.service.retireUnlisted();
    expect(w.file()?.hooks).toHaveLength(1);
    expect(w.calls.some(call => call.method === 'DELETE')).toBe(false);
    w.list([{ ...project, repos: [{ path: 'other', provider: 'github', remote: 'https://github.com/octo/other' }] }]);
    await w.service.retireUnlisted();
    expect(w.file()?.hooks).toEqual([]);
  });

  test('a project the list no longer names is left to its removal event, not read as a dropped repository', async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    w.list([]);
    await w.service.retireUnlisted();
    expect(w.file()?.hooks).toHaveLength(1);
  });

  test('disconnect: retireAccount deletes the hook on GitHub while the token exists and names nothing', async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    expect(await w.service.retireAccount('github-1' as never)).toEqual([]);
    expect(w.calls.at(-1)).toEqual({ method: 'DELETE', path: '/repos/octo/widgets/hooks/777' });
    expect(w.file()?.hooks).toEqual([]);
    expect(w.file()?.retiring).toEqual([]);
    expect(w.secrets.size).toBe(0);
  });

  test('disconnect: a hook GitHub will not delete is named for the person and its record is kept', async () => {
    const w = world({
      reply: call =>
        call.method === 'DELETE'
          ? { kind: 'answered', status: 500, body: undefined, paused: undefined }
          : { kind: 'answered', status: 201, body: { id: 777 }, paused: undefined },
    });
    await w.service.enable(P1, 'octo', 'widgets');
    const left = await w.service.retireAccount('github-1' as never);
    expect(left).toEqual(['webhook github.com/octo/widgets/settings/hooks']);
    expect(w.file()?.retiring).toHaveLength(1);
    expect(w.secrets.size).toBe(0);
  });

  test('disconnect: a left-over hook with the longest GitHub owner and repo names still fits one 200-character entry', async () => {
    const owner = 'o'.repeat(39);
    const repo = 'r'.repeat(100);
    const w = world({
      remote: `https://github.com/${owner}/${repo}`,
      reply: call =>
        call.method === 'DELETE'
          ? { kind: 'answered', status: 500, body: undefined, paused: undefined }
          : { kind: 'answered', status: 201, body: { id: 777 }, paused: undefined },
    });
    await w.service.enable(P1, owner, repo);
    const left = await w.service.retireAccount('github-1' as never);
    expect(left).toHaveLength(1);
    expect(left[0]?.length).toBeLessThanOrEqual(200);
  });

  test("disconnect: another account's hooks are left alone", async () => {
    const w = world();
    await w.service.enable(P1, 'octo', 'widgets');
    const before = w.calls.length;
    expect(await w.service.retireAccount('github-2' as never)).toEqual([]);
    expect(w.calls.length).toBe(before);
    expect(w.file()?.hooks).toHaveLength(1);
  });
});
