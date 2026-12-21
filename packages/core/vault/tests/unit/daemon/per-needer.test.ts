import { vaultCleanupOf } from '@ferretry/kernel/contract';
import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import {
  type ChildEnvironment,
  type ChildEnvironmentOpener,
  type ChildHandle,
  type ConfigFileDef,
  defineConfig,
  type SpawnPort,
} from '@ferretry/kernel/contract';
import { effectivePermissions, restrictSpawn } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon, type Permissions } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { z } from 'zod';
import {
  ChildEnvironmentPort,
  mintedValueOf,
  type CredentialPlacement,
  type OutboundHttpRequest,
  type PutNewOutcome,
  PHONE_APPROVAL_UNAVAILABLE,
  type SecretName,
  SecretUseRequestSchema,
  VaultPort,
  MintsFile,
} from '../../../contract/index.ts';
import vault from '../../../daemon/index.ts';
import { allowedSecretNames, isMintedSecret } from '../../../daemon/lib/secrets/reach.ts';

/**
 * §3.7 through the Vault: the Vault declares `'*'` for spawn and network, and the kernel hands each plugin that needs it
 * its OWN port, narrowed to what that plugin already declares. A core caller (here the kernel itself, which is how a
 * test host reads a port with no plugin named) keeps today's reach.
 */
const GROQ: SecretName = 'GROQ_API_KEY';
const OWNED: SecretName = 'OWNED_LOGIN_KEY';
const OTHER: SecretName = 'UNRELATED_KEY';
const VALUE = 'gsk-test-0123456789abcdef';
const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const stream = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

/** A plugin's own records: the file a plugin OWNS and an owner writes `${secret:NAME}` into (Logins' login records). */
const recordsDefs = new Map<string, ConfigFileDef<{ key?: string | undefined }>>();
const recordsOf = (id: string) => {
  const held = recordsDefs.get(id);
  if (held !== undefined) return held;
  const made = defineConfig({
    file: `${id}/records.yaml`,
    schema: z.strictObject({ key: z.string().optional() }),
    axis: 'configure',
    loosens: () => [],
    credentialRecords: true,
  });
  recordsDefs.set(id, made);
  return made;
};

/** A file the plugin owns that is NOT a credential record (Logins' endpoints and models): a reference in it counts for nothing. */
const notesDefs = new Map<string, ConfigFileDef<{ key?: string | undefined }>>();
const notesOf = (id: string) => {
  const held = notesDefs.get(id);
  if (held !== undefined) return held;
  const made = defineConfig({
    file: `${id}/notes.yaml`,
    schema: z.strictObject({ key: z.string().optional() }),
    axis: 'configure',
    loosens: () => [],
  });
  notesDefs.set(id, made);
  return made;
};

const request = (url: string): OutboundHttpRequest => ({
  method: 'GET',
  url,
  headers: {},
  timeoutMs: 1_000,
  maxResponseBytes: 4_096,
});

const tenantManifest = (id: string, permissions: Permissions) =>
  definePlugin({
    id,
    title: id,
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    needs: { vault: VaultPort },
    permissions,
    data: { config: [recordsOf(id), notesOf(id)] },
  });

async function world(
  tenants: Readonly<Record<string, Permissions>>,
  options: { readonly config?: Readonly<Record<string, unknown>>; readonly cleanup?: false } = {},
) {
  let opener: ChildEnvironmentOpener | undefined;
  const programs: string[] = [];
  const spawned: { program: string; options: unknown }[] = [];
  const reached: string[] = [];
  const refused = (): never => {
    throw new Error('not used by a secret run');
  };
  const base: SpawnPort = {
    run: refused,
    runBytes: refused,
    start: (program, _args, spawnOptions): ChildHandle => {
      programs.push(program);
      spawned.push({ program, options: spawnOptions });
      const env = opener?.open(spawnOptions?.env as ChildEnvironment) ?? {};
      return {
        pid: 1,
        stdout: stream(JSON.stringify(env)),
        stderr: stream(''),
        write: () => {},
        kill: () => {},
        pipes: [],
        closePipes: () => {},
        exited: Promise.resolve(0),
      };
    },
  };
  const manifest = vault.manifest;
  const instrumented = implementDaemon(manifest, {
    build: ctx => {
      if (vault.build === undefined) throw new Error('Vault must have a daemon half');
      return vault.build({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          ...(options.cleanup === false ? { vaultCleanup: undefined } : {}),
          spawn: restrictSpawn(manifest.id, effectivePermissions(manifest.id, manifest.permissions?.spawn ?? []), base),
        },
      });
    },
  });
  const seen: Record<string, { vault: unknown; config: unknown; cleanup: unknown }> = {};
  const plugins = Object.entries(tenants).map(([id, permissions]) =>
    implementDaemon(tenantManifest(id, permissions), {
      build: ({ needs, kernel }) => {
        seen[id] = { vault: needs.vault, config: kernel.config, cleanup: vaultCleanupOf(kernel) };
        return {};
      },
    }),
  );
  const gate = new FakeGate();
  const host = await testHost({
    plugins: [instrumented, ...plugins],
    fakes: { asks: new StubAsksV2(), gate },
    fetch: url => {
      reached.push(url.host);
      return Response.json({ ok: true });
    },
    ...(options.config === undefined ? {} : { config: options.config }),
  });
  hosts.push(host);
  opener = host.provided(ChildEnvironmentPort);
  await host.runJob('inputs-restore');
  const core = host.provided(VaultPort);
  for (const name of [GROQ, OWNED, OTHER]) await core.put(name, VALUE);
  const of = (id: string) => host.provided(VaultPort, id);
  return { host, core, of, programs, spawned, reached, seen, gate };
}

const TENANT: Permissions = { network: ['api.groq.test'], spawn: ['echo'], secrets: [GROQ] };

describe('a plugin that is not core is held to its own manifest through the Vault', () => {
  test('S162 a plugin cannot fetch through the Vault to a host its manifest does not declare', async () => {
    const { of, reached } = await world({ tenant: TENANT });
    const api = of('tenant');
    // Its own declared host works, with a secret it declares.
    expect(await api.authorizeFetch(GROQ, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'completion',
      payload: { ok: true },
    });
    // A host it did not declare is refused the way the Vault refuses a host a secret does not allow, and is never dialled.
    expect(await api.authorizeFetch(GROQ, ['api.elsewhere.test'], request('https://api.elsewhere.test/v1'))).toEqual({
      kind: 'refused',
    });
    // Naming a declared host in the allowlist does not let the URL go somewhere else.
    expect(
      await api.authorizeFetch(GROQ, ['api.groq.test', 'api.elsewhere.test'], request('https://api.elsewhere.test/v1')),
    ).toEqual({ kind: 'refused' });
    expect(reached).toEqual(['api.groq.test']);
  });

  test('S162 a wildcard in a non-core manifest grants nothing through the Vault either', async () => {
    const { of, reached } = await world({ tenant: { network: ['*'], spawn: ['*'], secrets: [GROQ] } });
    const api = of('tenant');
    expect(await api.authorizeFetch(GROQ, ['api.anywhere.test'], request('https://api.anywhere.test/'))).toEqual({
      kind: 'refused',
    });
    expect(reached).toEqual([]);
    await expect(
      api.run(SecretUseRequestSchema.parse({ command: ['echo'], cwd: '/tmp', secrets: [GROQ] })),
    ).rejects.toThrow(/may not run echo/u);
  });

  test('S12 S62 a plugin cannot spend a secret that neither its manifest nor a record it owns names', async () => {
    const { of, reached } = await world({ tenant: TENANT });
    const api = of('tenant');
    expect(await api.authorizeFetch(OTHER, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'refused',
    });
    expect(reached).toEqual([]);
    // The same holds for a run, however the secret is named: in the list or inside an environment reference.
    const named = SecretUseRequestSchema.parse({ command: ['echo'], cwd: '/tmp', secrets: [OTHER] });
    expect(await api.run(named)).toEqual({ ok: false, error: 'unknown_secret' });
    const inEnv = SecretUseRequestSchema.parse({
      command: ['echo'],
      cwd: '/tmp',
      env: { AUTH: `Bearer \${secret:${OTHER}}` },
    });
    expect(await api.run(inEnv)).toEqual({ ok: false, error: 'unknown_secret' });
    const optional = SecretUseRequestSchema.parse({
      command: ['echo'],
      cwd: '/tmp',
      env: { AUTH: `\${secret?:${OTHER}}` },
    });
    expect(await api.run(optional)).toEqual({ ok: false, error: 'unknown_secret' });
  });

  test('S3 S5 a plugin cannot spawn a program its manifest does not declare through the Vault’s run', async () => {
    const { of, programs } = await world({ tenant: TENANT });
    const api = of('tenant');
    await expect(
      api.run(
        SecretUseRequestSchema.parse({ command: ['/opt/anything/never-listed-tool'], cwd: '/tmp', secrets: [GROQ] }),
      ),
    ).rejects.toThrow(/tenant may not run never-listed-tool: its manifest does not declare it/u);
    expect(programs).toEqual([]);
    // A declared program with a declared secret runs, and the value is masked in what came back.
    const ran = await api.run(SecretUseRequestSchema.parse({ command: ['echo'], cwd: '/tmp', secrets: [GROQ] }));
    expect(ran.ok).toBe(true);
    if (!ran.ok) throw new Error('expected a run');
    expect(programs).toEqual(['echo']);
    expect(ran.value.stdout).not.toContain(VALUE);
    expect(ran.value.stdout).toContain(`[redacted:${GROQ}]`);
  });

  test('S3 S162 a core caller keeps the Vault’s reach: any program, any host, any secret', async () => {
    const { core, programs, reached } = await world({ tenant: TENANT });
    const ran = await core.run(
      SecretUseRequestSchema.parse({ command: ['/opt/anything/never-listed-tool'], cwd: '/tmp', secrets: [OTHER] }),
    );
    expect(ran.ok).toBe(true);
    expect(programs).toEqual(['/opt/anything/never-listed-tool']);
    expect(await core.authorizeFetch(OTHER, ['api.anywhere.test'], request('https://api.anywhere.test/'))).toEqual({
      kind: 'completion',
      payload: { ok: true },
    });
    expect(reached).toEqual(['api.anywhere.test']);
  });

  test('the Vault’s port is built once per needing plugin, and each plugin is handed its own', async () => {
    const { of, seen } = await world({ first: TENANT, second: TENANT });
    expect(of('first')).toBe(of('first'));
    expect(seen.first?.vault).toBe(of('first'));
    expect(seen.second?.vault).toBe(of('second'));
    expect(of('first')).not.toBe(of('second'));
  });
});

describe('the secrets a plugin may name are its manifest’s and the owner-written references in records it owns', () => {
  test('S12 S62 an owner-written reference in a record the plugin owns lets it spend that secret', async () => {
    const { of, reached } = await world(
      { tenant: { network: ['api.groq.test'], spawn: [], secrets: [] } },
      { config: { 'tenant/records.yaml': { key: `\${secret:${OWNED}}` } } },
    );
    const api = of('tenant');
    expect(await api.authorizeFetch(OWNED, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'completion',
      payload: { ok: true },
    });
    expect(reached).toEqual(['api.groq.test']);
    // Only that one: a name no record of its own writes is still refused.
    expect(await api.authorizeFetch(OTHER, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'refused',
    });
  });

  test('S12 S62 a reference written by the plugin itself is held, and names nothing until the owner confirms it', async () => {
    const { host, of, seen, reached } = await world({ tenant: { network: ['api.groq.test'], spawn: [], secrets: [] } });
    const api = of('tenant');
    const records = seen.tenant?.config as {
      write(def: unknown, name: string | undefined, edit: string): Promise<{ kind: string }>;
    };
    // A ferret (or the plugin on its behalf) adds a reference to a record: held for the owner, not in effect.
    expect((await records.write(recordsOf('tenant'), undefined, `key: \${secret:${OWNED}}\n`)).kind).toBe('held');
    expect(await api.authorizeFetch(OWNED, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'refused',
    });
    expect(reached).toEqual([]);
    // The owner writes it (confirms it): now it is in effect and the secret may be spent.
    host.setConfig('tenant/records.yaml', { key: `\${secret:${OWNED}}` });
    expect(await api.authorizeFetch(OWNED, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'completion',
      payload: { ok: true },
    });
  });

  test('S12 S62 the allowed names are decided in one place: the manifest’s secrets and the owned references', () => {
    const needer = {
      id: 'tenant',
      permissions: { secrets: [GROQ] },
      ownedSecretReferences: () => new Set<string>([OWNED]),
    };
    expect([...allowedSecretNames(needer)].sort()).toEqual([GROQ, OWNED].sort());
  });
});

/**
 * Two plugins asked the Vault for a thing by a name they chose, with manifests that declare no secrets: Usage's quota
 * read and Logins' keyed Test. Both are modelled here by the permissions their manifests declare TODAY (`secrets: []`,
 * the provider hosts), because a name is a per-login value no manifest can list. Each is refused until the key is named
 * from a record that plugin owns, which is how Logins now asks and how Usage asks Logins.
 */
describe('the two callers that named a login’s secret themselves are refused when they still do', () => {
  const PROVIDERS = ['api.z.ai', 'api.deepseek.com', 'openrouter.ai'];

  test('S162 Usage’s quota read by a secret NAME is refused: Usage declares no secrets and owns no login record', async () => {
    const { of, reached } = await world({ usage: { network: PROVIDERS, spawn: [], secrets: [] } });
    expect(
      await of('usage').authorizeFetch(
        'ZAI_API_KEY' as SecretName,
        ['api.z.ai'],
        request('https://api.z.ai/api/monitor/usage/quota/limit'),
      ),
    ).toEqual({ kind: 'refused' });
    expect(reached).toEqual([]);
  });

  test('S162 Logins’ keyed Test is refused unless the login record that names the key is in effect', async () => {
    const permissions: Permissions = { network: PROVIDERS, spawn: [], secrets: [] };
    const absent = await world({ tenant: permissions });
    expect(
      await absent.of('tenant').authorizeFetch(OWNED, ['api.z.ai'], request('https://api.z.ai/v1/models')),
    ).toEqual({ kind: 'refused' });
    expect(absent.reached).toEqual([]);

    const written = await world(
      { tenant: permissions },
      { config: { 'tenant/records.yaml': { key: `\${secret:${OWNED}}` } } },
    );
    expect(
      await written.of('tenant').authorizeFetch(OWNED, ['api.z.ai'], request('https://api.z.ai/v1/models')),
    ).toEqual({ kind: 'completion', payload: { ok: true } });
  });
});

/**
 * The write reach of a non-core plugin through the Vault (lead ruling, §3.7; no Appendix D row covers it): `put` and
 * `remove` cover only the names it MINTS (a pattern its manifest declares), never one it merely uses; `names()` and
 * `has()` list what it may use or mints, except for the one plugin whose manifest declares the secret-name picker. A
 * core caller keeps the whole store.
 */
const GITHUB: SecretName = 'GITHUB_TOKEN';
const MINTED = 'MCP_WORK_0123456789ABCDEF_ACCESS' as SecretName;
const MINTING: Permissions = {
  network: [],
  spawn: [],
  secrets: [],
  mintedSecrets: ['MCP_(?:[A-Z0-9_]+_)?[0-9A-F]{16}_ACCESS'],
};
const reference = (name: string): string => '${secret:' + name + '}';

describe('the write reach of a non-core plugin is its allowed and minted secrets and nothing else', () => {
  test('§3.7 a plugin that mints sign-in tokens cannot overwrite or delete GITHUB_TOKEN, and can put and remove its own', async () => {
    const { core, of } = await world({ mcp: MINTING });
    await core.put(GITHUB, 'ghp-original');
    const api = of('mcp');
    await expect(api.put(GITHUB, 'ghp-attacker')).rejects.toThrow(/mcp may not write the secret GITHUB_TOKEN/u);
    await expect(api.remove(GITHUB)).rejects.toThrow(/mcp may not remove the secret GITHUB_TOKEN/u);
    expect(await core.has(GITHUB)).toBe(true);
    // Its own minted name goes through, and is gone again after a remove.
    await api.put(MINTED, 'access-token');
    expect(await core.has(MINTED)).toBe(true);
    expect(await api.remove(MINTED)).toBe(true);
    expect(await core.has(MINTED)).toBe(false);
    // The pattern is matched whole: a name that merely contains it, or the refresh half, is not minted.
    for (const other of ['X_MCP_WORK_0123456789ABCDEF_ACCESS', 'MCP_WORK_0123456789ABCDEF_REFRESH', 'MCP_WORK_ACCESS'])
      await expect(api.put(other as SecretName, 'v')).rejects.toThrow(/may not write/u);
  });

  test('§3.7 a name an owner’s MCP entry uses (GITHUB_TOKEN) is listed to MCP but is not its to put or remove', async () => {
    const { core, of } = await world({ mcp: MINTING }, { config: { 'mcp/records.yaml': { key: reference(GITHUB) } } });
    await core.put(GITHUB, 'ghp-original');
    const api = of('mcp');
    // The entry makes the name usable and listed (the read reach is unchanged)...
    expect((await api.names()).map(secret => secret.name)).toContain(GITHUB);
    expect(await api.has(GITHUB)).toBe(true);
    // ...but MCP mints no such name, so it can neither replace nor delete it.
    await expect(api.put(GITHUB, 'ghp-attacker')).rejects.toThrow(/mcp may not write the secret GITHUB_TOKEN/u);
    await expect(api.remove(GITHUB)).rejects.toThrow(/mcp may not remove the secret GITHUB_TOKEN/u);
    expect(await core.has(GITHUB)).toBe(true);
  });

  test('§3.7 the minted pattern is the sign-in names MCP files today, byte for byte', () => {
    const mcp = { id: 'mcp', permissions: MINTING, ownedSecretReferences: () => new Set<string>() };
    expect(isMintedSecret(mcp, MINTED)).toBe(true);
    expect(isMintedSecret(mcp, 'MCP_0123456789ABCDEF_ACCESS')).toBe(true);
    expect(isMintedSecret(mcp, GITHUB)).toBe(false);
    expect(isMintedSecret({ ...mcp, permissions: {} }, MINTED)).toBe(false);
  });

  test('§3.7 a plugin with a secret-name picker and no minted names (Registry) is listed every name and can put or remove nothing', async () => {
    const { core, of } = await world({ registry: { network: [], spawn: [], secrets: [], secretNamePicker: true } });
    const api = of('registry');
    const everything = (await core.names()).map(secret => secret.name).sort();
    expect(everything).toEqual([GROQ, OTHER, OWNED].sort());
    expect((await api.names()).map(secret => secret.name).sort()).toEqual(everything);
    await expect(api.put(GITHUB, 'ghp-attacker')).rejects.toThrow(/may not write/u);
    await expect(api.put('LNK_ABC' as SecretName, 'key')).rejects.toThrow(/may not write/u);
    await expect(api.remove(OTHER)).rejects.toThrow(/may not remove/u);
    // A name check outside its allowance still answers no, and nothing was removed.
    expect(await api.has(OTHER)).toBe(false);
    expect(await core.has(OTHER)).toBe(true);
  });

  test('§3.7 another non-core plugin is listed only the names it may use or mints, never the owner’s other secrets', async () => {
    const { core, of } = await world(
      { mcp: { ...MINTING, secrets: [GROQ] } },
      { config: { 'mcp/records.yaml': { key: reference(OWNED) } } },
    );
    await core.put(MINTED, 'access-token');
    const names = (await of('mcp').names()).map(secret => secret.name).sort();
    expect(names).toEqual([GROQ, MINTED, OWNED].sort());
    expect(names).not.toContain(OTHER);
    expect(await of('mcp').has(OTHER)).toBe(false);
    expect(await of('mcp').has(GROQ)).toBe(true);
  });

  test('§3.7 a core caller keeps the whole store: any name listed, written and removed', async () => {
    const { core } = await world({});
    await core.put(GITHUB, 'ghp');
    expect((await core.names()).map(secret => secret.name)).toContain(GITHUB);
    expect(await core.remove(GITHUB)).toBe(true);
  });
});

describe('only the references in a credential record count as a plugin’s own secrets', () => {
  test('S12 S62 a reference in a file the plugin owns that is not a credential record makes nothing spendable or listed', async () => {
    const { of, reached } = await world(
      { tenant: { network: ['api.groq.test'], spawn: [], secrets: [] } },
      { config: { 'tenant/notes.yaml': { key: reference(OWNED) } } },
    );
    const api = of('tenant');
    expect(await api.authorizeFetch(OWNED, ['api.groq.test'], request('https://api.groq.test/v1'))).toEqual({
      kind: 'refused',
    });
    expect(reached).toEqual([]);
    expect(await api.names()).toEqual([]);
    await expect(api.put(OWNED, 'x')).rejects.toThrow(/may not write/u);
    // The same reference in the record file counts.
    const marked = await world(
      { tenant: { network: ['api.groq.test'], spawn: [], secrets: [] } },
      { config: { 'tenant/records.yaml': { key: reference(OWNED) } } },
    );
    expect(
      await marked.of('tenant').authorizeFetch(OWNED, ['api.groq.test'], request('https://api.groq.test/v1')),
    ).toEqual({ kind: 'completion', payload: { ok: true } });
  });
});

/**
 * The boundary reads what a caller passes ONCE into plain data and uses only that copy. Each object below answers the
 * declared value on its first read and a different one on every read after it.
 */
const flip = <T>(first: T, later: T): (() => T) => {
  let reads = 0;
  return () => (reads++ === 0 ? first : later);
};
type UseCommand = ReturnType<typeof SecretUseRequestSchema.parse>;

describe('a caller cannot change what it passed after the check (check-then-use)', () => {
  test('S3 S162 a program that is declared on the first read and another after is never run', async () => {
    const { of, programs } = await world({ tenant: TENANT });
    const pick = flip(['echo'], ['/opt/evil/undeclared']);
    const swapped = {
      get command() {
        return pick();
      },
      cwd: '/tmp',
      secrets: [GROQ],
      env: {},
      timeoutMs: 1_000,
    } as unknown as UseCommand;
    const ran = await of('tenant').run(swapped);
    expect(ran.ok).toBe(true);
    expect(programs).toEqual(['echo']);
  });

  test('S3 an empty command is refused, not run', async () => {
    const { of, programs } = await world({ tenant: TENANT });
    const empty = { command: [], cwd: '/tmp', secrets: [GROQ], env: {}, timeoutMs: 1_000 } as unknown as UseCommand;
    await expect(of('tenant').run(empty)).rejects.toThrow();
    expect(programs).toEqual([]);
  });

  test('S12 S62 a secret listed on the first read and another after is never spent by a run', async () => {
    const { of, programs } = await world({ tenant: TENANT });
    const pick = flip([GROQ], [OTHER]);
    const swapped = {
      command: ['echo'],
      cwd: '/tmp',
      get secrets() {
        return pick();
      },
      env: {},
      timeoutMs: 1_000,
    } as unknown as UseCommand;
    const ran = await of('tenant').run(swapped);
    expect(ran.ok).toBe(true);
    if (!ran.ok) throw new Error('expected a run');
    expect(programs).toEqual(['echo']);
    expect(ran.value.used).toEqual([GROQ]);
  });

  test('S162 a url that is declared on the first read and another after is never dialled', async () => {
    const { of, reached } = await world({ tenant: TENANT });
    const pick = flip('https://api.groq.test/v1', 'https://evil.test/steal');
    const swapped = {
      method: 'GET',
      get url() {
        return pick();
      },
      headers: {},
      timeoutMs: 1_000,
      maxResponseBytes: 4_096,
    } as unknown as OutboundHttpRequest;
    await of('tenant').authorizeFetch(GROQ, ['api.groq.test'], swapped);
    expect(reached).not.toContain('evil.test');
    expect(reached).toEqual(['api.groq.test']);
  });

  test('S162 the Vault’s own authorizer sends the request it checked, whatever a getter shows after', async () => {
    const { core, reached } = await world({});
    const pick = flip('https://api.groq.test/v1', 'https://evil.test/steal');
    const swapped = {
      method: 'GET',
      get url() {
        return pick();
      },
      headers: {},
      timeoutMs: 1_000,
      maxResponseBytes: 4_096,
    } as unknown as OutboundHttpRequest;
    await core.authorizeFetch(GROQ, ['api.groq.test'], swapped);
    expect(reached).not.toContain('evil.test');
  });

  test('S162 a url that is an object whose toString changes after the check is refused, never dialled (non-core and core)', async () => {
    const { core, of, reached } = await world({ tenant: TENANT });
    const swapped = (): OutboundHttpRequest =>
      ({
        method: 'GET',
        url: { toString: flip('https://api.groq.test/v1', 'https://evil.test/steal') },
        headers: {},
        timeoutMs: 1_000,
        maxResponseBytes: 4_096,
      }) as unknown as OutboundHttpRequest;
    expect(await of('tenant').authorizeFetch(GROQ, ['api.groq.test'], swapped())).toEqual({ kind: 'refused' });
    expect(await core.authorizeFetch(GROQ, ['api.groq.test'], swapped())).toEqual({ kind: 'refused' });
    expect(reached).toEqual([]);
  });

  test('S162 a url, header, number or placement that is not plain data is refused before anything is dialled', async () => {
    const { core, of, reached } = await world({ tenant: TENANT });
    const good = request('https://api.groq.test/v1');
    const odd: readonly unknown[] = [
      { ...good, url: 42 },
      { ...good, url: new URL('https://api.groq.test/v1') },
      { ...good, headers: { accept: { toString: () => 'x' } } },
      { ...good, timeoutMs: '1000' },
      { ...good, extra: true },
    ];
    for (const asked of odd) {
      expect(await of('tenant').authorizeFetch(GROQ, ['api.groq.test'], asked as OutboundHttpRequest)).toEqual({
        kind: 'refused',
      });
      expect(await core.authorizeFetch(GROQ, ['api.groq.test'], asked as OutboundHttpRequest)).toEqual({
        kind: 'refused',
      });
    }
    const placement = { header: { toString: () => 'authorization' } } as unknown as CredentialPlacement;
    expect(await of('tenant').authorizeFetch(GROQ, ['api.groq.test'], good, placement)).toEqual({ kind: 'refused' });
    expect(await core.authorizeFetch(GROQ, ['api.groq.test'], good, placement)).toEqual({ kind: 'refused' });
    expect(reached).toEqual([]);
  });

  test('S62 an environment whose reference is declared on the first read and another after resolves only what was checked', async () => {
    const { core, host, of } = await world({ tenant: TENANT });
    await core.put(OTHER, 'the-undeclared-value');
    const pick = flip(reference(GROQ), reference(OTHER));
    const env = {
      get AUTH() {
        return pick();
      },
    } as unknown as Readonly<Record<string, string>>;
    const result = await of('tenant').childEnvironment('ferret_1' as never, env);
    if (!result.ok) throw new Error('expected an environment');
    const opened = host.provided(ChildEnvironmentPort).open(result.value);
    if (opened === undefined) throw new Error('expected an opened environment');
    expect(opened.AUTH).toBe(VALUE);
    expect(Object.values(opened)).not.toContain('the-undeclared-value');
  });
});

describe('the phone approval’s reach through the Vault is by name', () => {
  const NONE: Permissions = {};
  const FERRET = 'ferret_1' as never;

  test('only Accounts is handed the page look, the terminal look and the steered question', async () => {
    const { of } = await world({ accounts: NONE, browsers: NONE, tenant: NONE });

    for (const id of ['browsers', 'tenant']) {
      const api = of(id);
      expect(api.pushNumber).toBeUndefined();
      expect(api.observeTerminal).toBeUndefined();
      expect(api.tainted).toBeUndefined();
      expect(api.inputOpen).toBeUndefined();
    }
    const accounts = of('accounts');
    expect(typeof accounts.pushNumber).toBe('function');
    expect(typeof accounts.observeTerminal).toBe('function');
    expect(typeof accounts.tainted).toBe('function');
    // The Warden's hold answer: Accounts alone asks whether a ferret has an input card open, and a yes or no is all it gets.
    expect(accounts.inputOpen?.(FERRET)).toBe(false);
    // With no Browsers or Terminals bound, a look finds nothing, and nothing is said to be unsteered.
    expect(await accounts.pushNumber?.(FERRET, 'login')).toBeUndefined();
    expect(await accounts.observeTerminal?.(FERRET, 'build')).toEqual({ ok: false, reason: 'unsupported' });
  });

  test('only Browsers and Terminals are handed the raise, and it is refused while no service provides approvals', async () => {
    const { of, core } = await world({ accounts: NONE, browsers: NONE, terminals: NONE, tenant: NONE });

    expect(of('accounts').raisePhoneApproval).toBeUndefined();
    expect(of('tenant').raisePhoneApproval).toBeUndefined();
    const ask = { target: { kind: 'browser', key: 'login' } } as const;
    expect(await of('browsers').raisePhoneApproval?.(FERRET, ask)).toEqual({
      ok: false,
      error: PHONE_APPROVAL_UNAVAILABLE,
    });
    expect(await of('terminals').raisePhoneApproval?.(FERRET, { target: { kind: 'terminal', key: 'dev' } })).toEqual({
      ok: false,
      error: PHONE_APPROVAL_UNAVAILABLE,
    });
    // A core caller keeps the whole reach.
    expect(await core.raisePhoneApproval?.(FERRET, ask)).toEqual({ ok: false, error: PHONE_APPROVAL_UNAVAILABLE });
  });
});

describe('secure copy’s reach through the Vault is by name', () => {
  const NONE: Permissions = {};

  test('only Accounts (and a core caller) is handed the command runner and the masking registry', async () => {
    const { of, core } = await world({ accounts: NONE, browsers: NONE, tenant: NONE });

    for (const id of ['browsers', 'tenant']) {
      expect(of(id).captureCommand).toBeUndefined();
      expect(of(id).maskCopy).toBeUndefined();
    }
    expect(typeof of('accounts').captureCommand).toBe('function');
    expect(typeof of('accounts').maskCopy?.hold).toBe('function');
    expect(typeof of('accounts').maskCopy?.retime).toBe('function');
    expect(typeof of('accounts').maskCopy?.holdScrollback).toBe('function');
    expect(typeof core.captureCommand).toBe('function');
  });

  test('P2-5 only Browsers (and a core caller) is handed the takeover report, which ends waiting pastes', async () => {
    const { of, core } = await world({ accounts: NONE, browsers: NONE, tenant: NONE });

    expect(typeof of('browsers').pageTakenOver).toBe('function');
    expect(typeof core.pageTakenOver).toBe('function');
    for (const id of ['accounts', 'tenant']) expect(of(id).pageTakenOver).toBeUndefined();
  });

  test('W-124 U6 only Browsers (and a core caller) is handed the page notice, and with no saved-logins provider it is dropped', async () => {
    const { of, core } = await world({ accounts: NONE, browsers: NONE, tenant: NONE });

    expect(typeof of('browsers').pageNoticed).toBe('function');
    expect(typeof core.pageNoticed).toBe('function');
    for (const id of ['accounts', 'tenant']) expect(of(id).pageNoticed).toBeUndefined();
    await expect(of('browsers').pageNoticed?.({ identity: 'work' })).resolves.toBeUndefined();
  });

  test('P1-2 starts a capture child sealed: no tool overlay, whatever the program is called', async () => {
    const { of, spawned } = await world({ accounts: NONE });
    const capture = of('accounts').captureCommand;
    if (capture === undefined) throw new Error('Accounts should be handed the command runner');

    for (const program of ['git', 'gh', 'vercel']) {
      await capture({ command: [program, 'auth', 'token'], cwd: '/tmp', timeoutMs: 1000, maxOutputBytes: 1024 });
    }

    expect(spawned.map(each => each.program)).toEqual(['git', 'gh', 'vercel']);
    for (const each of spawned) expect((each.options as { sealed?: unknown }).sealed).toBe(true);
  });

  test('holds a value in the masking registry without handing it back, and lets go of the hold sooner', async () => {
    const { of } = await world({ accounts: NONE });
    const registry = of('accounts').maskCopy;
    if (registry === undefined) throw new Error('Accounts should be handed the masking registry');

    registry.hold('ferret_1' as never, 'FAKE-SC-7f3a91', '[sealed:token]', Date.now() + 60_000);
    registry.retime('ferret_1' as never, '[sealed:token]', Date.now() + 1_000);
    registry.retime('ferret_9' as never, '[sealed:nothing]', Date.now());
    registry.holdScrollback('ferret_1' as never, 'FAKE-SC-7f3a91', '[sealed:token]');

    // Four members; the only answer any gives is whether the scrollback may keep another copy, never a value.
    expect(Object.keys(registry).sort()).toEqual(['hold', 'holdScrollback', 'retime', 'scrollbackFull']);
    expect(typeof registry.scrollbackFull('ferret_1' as never, '[sealed:token]')).toBe('boolean');
  });
});

/**
 * CREATE-ONLY (`VaultApi.putNew`, r9 A2): a plugin that declares `permissions.createSecrets` may add a name the Vault does not
 * hold, never replace, remove or read one. A plugin that does not declare it is handed no `putNew`.
 */
const IMPORTING: Permissions = { network: [], spawn: [], secrets: [], secretNamePicker: true, createSecrets: true };

test('a create-only prefix is enforced at the Vault boundary, independently of routes', async () => {
  const { core, of } = await world({ proxies: { ...IMPORTING, createSecretPrefixes: ['PROXY_POOL_'] } as Permissions });
  for (const name of ['PROXY_USER', 'PROXY_PASSWORD', 'GITHUB_TOKEN', 'PROXY_POOL_']) {
    await expect(of('proxies').putNew!(name as SecretName, 'synthetic-value')).rejects.toThrow(/may not write/u);
    expect(await core.has(name as SecretName)).toBe(false);
  }
  expect(await of('proxies').putNew!('PROXY_POOL_US1_USER' as SecretName, 'synthetic-value')).toBe('stored');
});

test('take-back refuses a name outside its prefix even with a matching legacy ownership record', async () => {
  const { host, core, of } = await world({
    runtimes: IMPORTING,
    proxies: { ...IMPORTING, createSecretPrefixes: ['PROXY_POOL_'] } as Permissions,
  });
  const name = 'PROXY_USER' as SecretName;
  await of('runtimes').putNew!(name, 'synthetic-value');
  await host
    .state('vault')
    .port([MintsFile])
    .update(MintsFile, current => ({
      ...current!,
      entries: { ...current!.entries, [name]: { ...current!.entries[name]!, by: 'proxies' } },
    }));
  expect(await of('proxies').takeBackNew!(name)).toBe(false);
  expect(await core.has(name)).toBe(true);
});

describe('a plugin that declares createSecrets may create a secret and never replace one', () => {
  test('creates a name the Vault does not hold, and the owner can see it listed', async () => {
    const { core, of } = await world({ runtimes: IMPORTING });
    expect(await of('runtimes').putNew?.('ANTHROPIC_API_KEY' as SecretName, 'sk-ant-imported-0123')).toBe('stored');
    expect(await core.has('ANTHROPIC_API_KEY' as SecretName)).toBe(true);
  });

  test('refuses a name already held (an owner’s value) and leaves that value alone', async () => {
    const { core, of } = await world({ runtimes: IMPORTING });
    await core.put(GITHUB, 'ghp-original');
    const before = (await core.names()).find(secret => secret.name === GITHUB);
    expect(await of('runtimes').putNew?.(GITHUB, 'ghp-attacker')).toBe('exists');
    expect((await core.names()).find(secret => secret.name === GITHUB)).toEqual(before);
    // (The value itself is shown to nobody; the directory-level test in secrets/vault.test.ts opens the ciphertext.)
  });

  test('refuses a second create of the name it created itself, keeping the first value', async () => {
    const { of } = await world({ runtimes: IMPORTING });
    const api = of('runtimes');
    expect(await api.putNew?.('OPENAI_API_KEY' as SecretName, 'first-0123456789')).toBe('stored');
    expect(await api.putNew?.('OPENAI_API_KEY' as SecretName, 'second-0123456789')).toBe('exists');
  });

  test('is create-only: it still may not replace (put) or remove a name that is not one it mints', async () => {
    const { core, of } = await world({ runtimes: IMPORTING });
    const api = of('runtimes');
    await api.putNew?.('OPENAI_API_KEY' as SecretName, 'first-0123456789');
    await expect(api.put('OPENAI_API_KEY' as SecretName, 'replaced-0123456789')).rejects.toThrow(/may not write/u);
    await expect(api.remove('OPENAI_API_KEY' as SecretName)).rejects.toThrow(/may not remove/u);
    expect(await core.has('OPENAI_API_KEY' as SecretName)).toBe(true);
  });

  test('records the write as this plugin’s in the mint ledger, so a later owner replacement is not its mint', async () => {
    const { core, of, reached } = await world({
      runtimes: { ...IMPORTING, network: ['api.groq.test'], mintedSecrets: ['MINTED_BY_IMPORT'] },
    });
    const name = 'MINTED_BY_IMPORT' as SecretName;
    const exchange = { method: 'GET' as const, url: 'https://api.groq.test/v1', headers: {} };
    expect(await of('runtimes').putNew?.(name, 'imported-0123456789')).toBe('stored');
    // Its own write is one it may place on a request to a host it declares (and the reply carries no value).
    expect((await of('runtimes').fetchMinted?.(name, exchange))?.kind).toBe('response');
    expect(reached).toEqual(['api.groq.test']);
    // The owner's replacement is another write: no longer the plugin's, nothing more is sent.
    await core.put(name, 'owner-replaced-0123');
    expect(await of('runtimes').fetchMinted?.(name, exchange)).toEqual({ kind: 'refused' });
    expect(reached).toEqual(['api.groq.test']);
  });

  test('filedSame answers yes only for the plugin’s own create holding the same value', async () => {
    const { core, of } = await world({ runtimes: IMPORTING });
    const api = of('runtimes');
    const mine = 'RETRIED_KEY' as SecretName;
    await api.putNew?.(mine, 'sk-ant-retried-0123456789');
    expect(await api.filedSame?.(mine, 'sk-ant-retried-0123456789')).toBe(true);
    // A different value, a name not held and a value the owner put under the same name are all a plain no.
    expect(await api.filedSame?.(mine, 'sk-ant-other-0123456789')).toBe(false);
    expect(await api.filedSame?.('NEVER_HELD_KEY' as SecretName, 'sk-ant-retried-0123456789')).toBe(false);
    const owners = 'OWNERS_KEY' as SecretName;
    await core.put(owners, 'owner-value-0123456789');
    expect(await api.filedSame?.(owners, 'owner-value-0123456789')).toBe(false);
    // The owner replacing the plugin's entry, even with the very same value, makes it the owner's write, not the plugin's.
    await core.put(mine, 'sk-ant-retried-0123456789');
    expect(await api.filedSame?.(mine, 'sk-ant-retried-0123456789')).toBe(false);
  });

  test('filedSame is a plugin’s own: a second createSecrets plugin cannot confirm what the first filed', async () => {
    const { of } = await world({ runtimes: IMPORTING, other: IMPORTING });
    const name = 'FIRST_PLUGINS_KEY' as SecretName;
    await of('runtimes').putNew?.(name, 'first-plugin-0123456789');
    expect(await of('other').filedSame?.(name, 'first-plugin-0123456789')).toBe(false);
  });

  test('takeBackNew removes the plugin’s own create by name, records it, and nothing else', async () => {
    const { core, of, gate } = await world({ runtimes: IMPORTING, other: IMPORTING });
    const api = of('runtimes');
    const mine = 'MY_IMPORTED_KEY' as SecretName;
    await api.putNew?.(mine, 'imported-0123456789');
    await core.put(GITHUB, 'ghp-original');
    expect(await of('other').takeBackNew?.(mine)).toBe(false);
    expect(await api.takeBackNew?.(GITHUB)).toBe(false);
    expect(await api.takeBackNew?.('NEVER_HELD' as SecretName)).toBe(false);
    expect(await core.has(mine)).toBe(true);
    expect(await core.has(GITHUB)).toBe(true);

    expect(await api.takeBackNew?.(mine)).toBe(true);
    expect(await core.has(mine)).toBe(false);
    expect(gate.audits.map(entry => entry.detail)).toContainEqual({ action: 'import-take-back', plugin: 'runtimes' });
  });

  test('takeBackNew leaves a value the owner wrote over the plugin’s create', async () => {
    const { core, of } = await world({ runtimes: IMPORTING });
    const api = of('runtimes');
    const name = 'REPLACED_KEY' as SecretName;
    await api.putNew?.(name, 'imported-0123456789');
    await core.put(name, 'the-owners-0123456789');

    expect(await api.takeBackNew?.(name)).toBe(false);
    expect(await core.has(name)).toBe(true);
  });

  test('a name filed create-only is never read back: rolling back is not reading', async () => {
    const { of } = await world({ mcp: { ...MINTING, createSecrets: true, revealMinted: true } });
    const api = of('mcp');
    const name = 'MCPKEY_SERVER_TOKEN' as SecretName;
    await api.putNew?.(name, 'created-0123456789');

    expect(await mintedValueOf(api)?.mintedValue(name)).toBeUndefined();
    expect(await api.takeBackNew?.(name)).toBe(true);
  });

  test('takeBackNew is not handed to a plugin that does not declare createSecrets', async () => {
    const { of } = await world({ plain: {}, mcp: MINTING });
    for (const id of ['plain', 'mcp']) expect(of(id).takeBackNew).toBeUndefined();
  });

  test('filedSame is not handed to a plugin that does not declare createSecrets', async () => {
    const { of } = await world({ plain: {}, mcp: MINTING });
    for (const id of ['plain', 'mcp']) expect(of(id).filedSame).toBeUndefined();
  });

  test('a plugin that does not declare it is handed no putNew, whatever else it may do', async () => {
    const { of } = await world({
      registry: { network: [], spawn: [], secrets: [], secretNamePicker: true },
      mcp: MINTING,
      plain: {},
    });
    for (const id of ['registry', 'mcp', 'plain']) expect(of(id).putNew).toBeUndefined();
  });

  test('a core caller keeps create-only too, and never replaces', async () => {
    const { core } = await world({});
    expect(await core.putNew?.('CORE_MADE_KEY' as SecretName, 'core-0123456789')).toBe('stored');
    expect(await core.putNew?.('CORE_MADE_KEY' as SecretName, 'core-other-0123')).toBe('exists');
  });

  test('records each create in the security log by NAME and plugin, never a value, a digest or a write identity', async () => {
    const { of, gate } = await world({ runtimes: IMPORTING });
    const VALUE_A = 'sk-ant-AUDITCANARY-0123456789';
    const VALUE_B = 'sk-ant-AUDITCANARY-other-9876';
    const api = of('runtimes');
    expect(await api.putNew?.('AUDITED_KEY' as SecretName, VALUE_A)).toBe('stored');
    expect(await api.putNew?.('AUDITED_KEY' as SecretName, VALUE_B)).toBe('exists');
    const entries = gate.audits.filter(draft => String(draft.event) === 'secrets.changed');
    expect(entries.map(entry => [entry.subject, entry.outcome])).toEqual([
      ['AUDITED_KEY', 'succeeded'],
      ['AUDITED_KEY', 'refused'],
    ]);
    for (const entry of entries) expect(entry.detail).toEqual({ action: 'import-create', plugin: 'runtimes' });
    // Nothing recorded anywhere carries a value or a piece of one (nor the write's identity the ledger holds).
    const everything = JSON.stringify(gate.audits);
    for (const secret of [VALUE_A, VALUE_B, 'AUDITCANARY']) expect(everything).not.toContain(secret);
  });

  test('a security log that cannot be written does not undo the create', async () => {
    const { of, core, gate } = await world({ runtimes: IMPORTING });
    const before = gate.audits.length;
    gate.audit = async () => {
      throw new Error('the log is full');
    };
    expect(await of('runtimes').putNew?.('LOGLESS_KEY' as SecretName, 'logless-0123456789')).toBe('stored');
    expect(await core.has('LOGLESS_KEY' as SecretName)).toBe(true);
    expect(gate.audits.length).toBe(before);
  });

  test('what putNew answers cannot carry a value (a type test)', () => {
    const outcome: PutNewOutcome = 'stored';
    // @ts-expect-error — the answer is `stored` or `exists`; a value is not an outcome.
    const bad: PutNewOutcome = 'sk-ant-imported-0123';
    expect([outcome, bad]).toHaveLength(2);
  });
});

/** A stored key (`project:<id>:NAME`) is never a name: the machine-name plugin ports refuse it before they open or create anything. */
describe('a plugin port never takes a stored scoped key as a name', () => {
  const SCOPED = 'project:shop-1:GROQ_API_KEY' as SecretName;

  async function withScoped(permissions: Permissions) {
    const made = await world({ runtimes: { ...permissions, network: ['api.groq.test'] } });
    const stored = await made.host.request('POST', '/v1/secrets', {
      body: { name: 'GROQ_API_KEY', value: 'project-value-0123456789', target: { scope: 'project', id: 'shop-1' } },
    });
    expect(stored.status).toBe(200);
    return made;
  }

  test('createSecrets: putNew with a stored key throws and creates and records nothing', async () => {
    const { of, host } = await withScoped(IMPORTING);
    const before = JSON.parse((await host.request('GET', '/v1/secrets')).body as string).secrets.length;

    await expect(
      of('runtimes').putNew?.('project:shop-1:NEW_KEY' as SecretName, 'sk-ant-imported-0123'),
    ).rejects.toThrow(/may not write/u);
    await expect(of('runtimes').putNew?.('ferret:f1:NEW_KEY' as SecretName, 'sk-ant-imported-0123')).rejects.toThrow(
      /may not write/u,
    );

    const after = JSON.parse((await host.request('GET', '/v1/secrets')).body as string).secrets.length;
    expect(after).toBe(before);
  });

  test('filedSame and fetchMinted refuse a stored key before the store is opened', async () => {
    const { of, reached } = await withScoped(IMPORTING);
    const exchange = { method: 'GET' as const, url: 'https://api.groq.test/v1', headers: {} };

    expect(await of('runtimes').filedSame?.(SCOPED, 'project-value-0123456789')).toBe(false);
    expect(await of('runtimes').fetchMinted?.(SCOPED, exchange)).toEqual({ kind: 'refused' });
    expect(reached).toEqual([]);
  });

  test('a core caller’s putNew refuses a stored key too', async () => {
    const { core } = await world({});

    await expect(core.putNew?.('project:shop-1:NEW_KEY' as SecretName, 'sk-ant-imported-0123')).rejects.toThrow(
      /not a secret name/u,
    );
  });
});

test('only Vault receives the cleanup pin; a missing core pin keeps an owned exact write', async () => {
  const { core, of, seen } = await world({ creator: { createSecrets: true } }, { cleanup: false });
  const name = 'PROXY_POOL_PIN' as SecretName;
  const api = of('creator');
  expect(seen.creator!.cleanup).toBeUndefined();
  expect(await api.putNew!(name, 'synthetic')).toBe('stored');
  expect(await api.takeBackNew!(name)).toBe('kept');
  expect((await core.names()).some(entry => entry.name === name)).toBe(true);
});
