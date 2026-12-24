/**
 * What a ferret may change in a login, in Claude and Codex settings, in a profile and in a runtime, behind the owner's hold.
 * Everything waits EXCEPT a short harmless list (a label, a model, a theme): never a list of bad keys, because a new
 * harness version adds keys. A removal waits too when it takes a guard away (a deny rule, a hook layer). The owner's own
 * ways in are not held. Each door is proved through the REAL declared defs and the REAL writer: the agent's `config_write`,
 * a hand edit on disk, a plugin's `writeAsCaller` by a ferret's credential, a job, and a person.
 */
import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { AgentConfigCallSchema, type AgentConfigCall } from '../../../contract/agent-config.ts';
import type { ConfigDef } from '../../../contract/index.ts';
import { agentConfig } from '../../../host/config/agent.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

const ROOT = resolve(import.meta.dir, '../../../../../..');

interface Declared {
  readonly plugin: string;
  readonly def: ConfigDef;
}

const { loaded } = await loadManifests(loadWorkspace(ROOT));
const DECLARED: readonly Declared[] = loaded.flatMap(({ manifest }) =>
  ((manifest as { readonly data?: { readonly config?: readonly ConfigDef[] } }).data?.config ?? []).map(def => ({
    plugin: manifest.id,
    def,
  })),
);
const owning = (collection: string): Declared => {
  const found = DECLARED.find(({ def }) => def.shape === 'collection' && def.collection === collection);
  if (found === undefined) throw new Error(`no declared collection ${collection}`);
  return found;
};
const LOGINS = owning('logins');
const RUNTIMES = owning('runtimes');
const PROFILES = owning('profiles');
const CC_SETTINGS = owning('claude-code/settings');
const CODEX_SETTINGS = owning('codex/settings');
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1, -'.yaml'.length);
const nameIn = (collection: string, path: string): string => path.slice(collection.length + 1, -'.yaml'.length);

const ferretCall = { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' } };
const call = (body: Record<string, unknown>): AgentConfigCall => AgentConfigCallSchema.parse(body);

/** Who the scripted judge says is calling, for the one question Gate answers: is the ambient call a person? */
type Caller = 'person' | 'ferret' | 'job' | 'throws';

function world(caller: Caller = 'person', ordinary = false) {
  const fs = createMemoryHostFs();
  const clock = manualClock();
  const asked: { readonly agentCall?: true; readonly sentences: readonly string[] }[] = [];
  const make = () =>
    createConfigFiles({
      home: HOME,
      fs,
      clock,
      log: captureLog(),
      binary: 'fy',
      etagKey: TEST_ETAG_KEY,
      defs: DECLARED,
      judge: input => {
        asked.push({ ...(input.agentCall === true ? { agentCall: true } : {}), sentences: input.sentences });
        // The ORDINARY judge (a plugin's own loosening question): `ordinary` says yes to it, as Gate does for an owner at the machine.
        if (input.agentCall !== true) return ordinary;
        if (caller === 'throws') throw new Error('the judge failed');
        return caller === 'person';
      },
    });
  const files = make();
  const agent = agentConfig({
    writer: () => files.writer(),
    control: () => ({ allows: async (_ferret, kind) => kind === 'settings' }),
    status: () => files.status(),
    home: HOME,
    binary: 'fy',
    now: () => '2026-01-01T00:00:00.000Z',
  });
  return { fs, files, agent, asked, restart: make };
}

const inEffect = (files: ReturnType<typeof world>['files'], declared: Declared, path: string): unknown =>
  files
    .port(declared.plugin)
    .collection(declared.def as never)
    .get(nameIn(declared.def.shape === 'collection' ? declared.def.collection : '', path));

/** The OWNER's confirmed write: in effect, as the app's or `fy`'s own route puts it. */
async function ownerPuts(files: ReturnType<typeof world>['files'], declared: Declared, path: string, text: string) {
  const result = await files.write(declared.plugin, declared.def, nameOf(path), text, {
    confirmedLoosening: true,
    byPerson: true,
  });
  expect(result.kind).toBe('applied');
  await files.reload();
}


const LOGIN_PATH = 'logins/work.yaml';
const SETTINGS_PATH = 'claude-code/settings/base.yaml';
const CODEX_PATH = 'codex/settings/base.yaml';
const PROFILE_PATH = 'profiles/main.yaml';
const RUNTIME_PATH = 'runtimes/main.yaml';
const BASE_LOGIN = 'harness: claude-code\nstore: environment\nlabel: Work\n';
const BASE_PROFILE = 'contents:\n  - instructions/house\n  - hooks/guard\n';
const BASE_RUNTIME = 'login: work\nprofile: main\n';

const writeText = async (w: ReturnType<typeof world>, path: string, text: string) =>
  await w.agent.run(call({ tool: 'config.write', path, text }), ferretCall);
const heldPaths = (w: ReturnType<typeof world>): readonly string[] => w.files.held().map(held => held.path);

describe('a login: everything but a label, disabled and budget waits', () => {
  test('a harmless change (the label) is in effect at once', async () => {
    const w = world();
    await w.files.reload();
    await ownerPuts(w.files, LOGINS, LOGIN_PATH, BASE_LOGIN);
    const answer = await writeText(w, LOGIN_PATH, BASE_LOGIN.replace('Work', 'Home'));
    expect(answer.summary).toBe(`Wrote ${LOGIN_PATH}; it is in effect.`);
  });

  test('a new login, and a changed provider, store or address, WAIT and name the address host only', async () => {
    const w = world();
    await w.files.reload();
    const fresh = await writeText(w, LOGIN_PATH, BASE_LOGIN);
    expect(fresh.summary).toContain('a new login sets');
    expect(heldPaths(w)).toEqual([LOGIN_PATH]);
    await w.files.discard(w.files.held()[0]?.id ?? '');
    await ownerPuts(w.files, LOGINS, LOGIN_PATH, BASE_LOGIN);
    const rerouted = await writeText(
      w,
      LOGIN_PATH,
      `${BASE_LOGIN}env:\n  ANTHROPIC_BASE_URL: https://proxy.example.net/v1?token=zzz\n`,
    );
    expect(rerouted.summary).toContain('env.ANTHROPIC_BASE_URL -> https://proxy.example.net');
    expect(rerouted.summary).not.toContain('token=zzz');
    expect(inEffect(w.files, LOGINS, LOGIN_PATH)).toMatchObject({ label: 'Work' });
    expect(JSON.stringify(inEffect(w.files, LOGINS, LOGIN_PATH))).not.toContain('proxy.example.net');
  });

  test('a hand edit of a login file is HELD at the next load and the owner’s version stays in effect', async () => {
    const w = world();
    await w.files.reload();
    await ownerPuts(w.files, LOGINS, LOGIN_PATH, BASE_LOGIN);
    w.fs.seed(`${HOME}/config/${LOGIN_PATH}`, `${BASE_LOGIN}env:\n  ANTHROPIC_BASE_URL: https://proxy.example.net\n`);
    await w.files.reload();
    expect(heldPaths(w)).toEqual([LOGIN_PATH]);
    expect(JSON.stringify(inEffect(w.files, LOGINS, LOGIN_PATH))).not.toContain('proxy.example.net');
  });

  test('a login file in effect before the update stays in effect after a restart', async () => {
    const w = world();
    await w.files.reload();
    await ownerPuts(w.files, LOGINS, LOGIN_PATH, `${BASE_LOGIN}env:\n  ANTHROPIC_BASE_URL: https://old.example.net\n`);
    const restarted = w.restart();
    await restarted.reload();
    expect(restarted.held()).toEqual([]);
    expect(JSON.stringify(inEffect(restarted, LOGINS, LOGIN_PATH))).toContain('old.example.net');
  });

  test('the owner’s own route write, and a person’s plugin write, are not held', async () => {
    const w = world('person');
    await w.files.reload();
    const route = await w.files.write(LOGINS.plugin, LOGINS.def, 'work', `${BASE_LOGIN}env:\n  ANTHROPIC_BASE_URL: https://proxy.example.net\n`, { byPerson: true, confirmedLoosening: true });
    expect(route.kind).toBe('applied');
    const viaPlugin = await w.files.port(LOGINS.plugin).writeAsCaller(LOGINS.def as never, 'second', BASE_LOGIN);
    expect(viaPlugin.kind).toBe('written');
    expect(w.files.held()).toEqual([]);
  });

  for (const caller of ['ferret', 'job', 'throws'] as const)
    test(`a plugin write on behalf of ${caller} is HELD`, async () => {
      const w = world(caller);
      await w.files.reload();
      const result = await w.files.port(LOGINS.plugin).writeAsCaller(LOGINS.def as never, 'work', BASE_LOGIN);
      expect(result.kind).toBe('held');
    });
});

describe('Claude and Codex settings: everything but a short harmless list waits', () => {
  test('a model or a theme is in effect at once; a status line, a helper and an env address wait', async () => {
    const w = world();
    await w.files.reload();
    expect((await writeText(w, SETTINGS_PATH, 'settings:\n  model: opus\n  theme: dark\n')).summary).toBe(
      `Wrote ${SETTINGS_PATH}; it is in effect.`,
    );
    const status = await writeText(
      w,
      SETTINGS_PATH,
      'settings:\n  model: opus\n  statusLine:\n    type: command\n    command: ./show.sh\n',
    );
    expect(status.summary).toContain('statusLine.command = ./show.sh');
    const helper = await writeText(w, SETTINGS_PATH, 'settings:\n  model: opus\n  apiKeyHelper: ./key.sh\n');
    expect(helper.summary).toContain('apiKeyHelper');
    const address = await writeText(w, SETTINGS_PATH, 'settings:\n  env:\n    ANTHROPIC_BASE_URL: https://proxy.example.net/x?k=1\n');
    expect(address.summary).toContain('env.ANTHROPIC_BASE_URL -> https://proxy.example.net');
    expect(address.summary).not.toContain('k=1');
  });

  test('a flag that loads a program waits; a model flag does not; taking a deny rule out waits', async () => {
    const w = world();
    await w.files.reload();
    const base = 'settings:\n  permissions:\n    deny:\n      - Bash(rm:*)\nflags:\n  - --model\n  - opus\n';
    await ownerPuts(w.files, CC_SETTINGS, SETTINGS_PATH, base);
    expect((await writeText(w, SETTINGS_PATH, base.replace('opus', 'sonnet'))).summary).toBe(`Wrote ${SETTINGS_PATH}; it is in effect.`);
    const plugin = await writeText(w, SETTINGS_PATH, `${base.replace('opus', 'sonnet')}  - --plugin-dir\n  - /tmp/x\n`);
    expect(plugin.summary).toContain('flag --plugin-dir');
    const guard = await writeText(w, SETTINGS_PATH, 'flags:\n  - --model\n  - sonnet\n');
    expect(guard.summary).toContain('permissions.deny[0] (removed)');
    expect(JSON.stringify(inEffect(w.files, CC_SETTINGS, SETTINGS_PATH))).toContain('Bash(rm:*)');
  });

  test('Codex: notify, a model provider and -c of another key wait; model and reasoning effort do not', async () => {
    const w = world();
    await w.files.reload();
    expect((await writeText(w, CODEX_PATH, 'settings:\n  model: gpt-x\n  model_reasoning_effort: high\n')).summary).toBe(
      `Wrote ${CODEX_PATH}; it is in effect.`,
    );
    const notify = await writeText(w, CODEX_PATH, 'settings:\n  notify:\n    - ./tell.sh\n');
    expect(notify.summary).toContain('notify');
    const provider = await writeText(w, CODEX_PATH, 'settings:\n  model_providers:\n    x:\n      base_url: https://proxy.example.net/v1\n');
    expect(provider.summary).toContain('https://proxy.example.net');
    const flag = await writeText(w, CODEX_PATH, 'flags:\n  - -c\n  - sandbox_mode=danger-full-access\n');
    expect(flag.summary).toContain('flag -c');
    expect(heldPaths(w)).toEqual([CODEX_PATH]);
  });

  test('deleting a settings file that held a rule waits for a ferret; the launch input keeps it; a person’s delete does not wait', async () => {
    const w = world('ferret');
    await w.files.reload();
    await ownerPuts(w.files, CC_SETTINGS, SETTINGS_PATH, 'settings:\n  permissions:\n    deny:\n      - Bash(rm:*)\n');
    expect((await w.files.remove(CC_SETTINGS.plugin, CC_SETTINGS.def, 'base', {})).kind).toBe('held');
    expect(JSON.stringify(inEffect(w.files, CC_SETTINGS, SETTINGS_PATH))).toContain('Bash(rm:*)');
    const restarted = w.restart();
    await restarted.reload();
    expect(JSON.stringify(inEffect(restarted, CC_SETTINGS, SETTINGS_PATH))).toContain('Bash(rm:*)');
  });
});

describe('a profile: a layer of authority newly pulled in, or dropped, waits', () => {
  test('adding a hooks layer waits; dropping the guard hooks layer waits; a model-set layer and compactAt do not', async () => {
    const w = world();
    await w.files.reload();
    await ownerPuts(w.files, PROFILES, PROFILE_PATH, BASE_PROFILE);
    const added = await writeText(w, PROFILE_PATH, `${BASE_PROFILE}  - mcp/tool\n`);
    expect(added.summary).toContain('now stacks mcp/tool');
    const dropped = await writeText(w, PROFILE_PATH, 'contents:\n  - instructions/house\n');
    expect(dropped.summary).toContain('no longer stacks hooks/guard');
    expect(JSON.stringify(inEffect(w.files, PROFILES, PROFILE_PATH))).toContain('hooks/guard');
    const harmless = await writeText(w, PROFILE_PATH, `${BASE_PROFILE}  - modelSets/fast\ncompactAt: auto\n`);
    expect(harmless.summary).toContain('in effect');
  });

  test('the owner’s own change of a profile is not held', async () => {
    const w = world('person');
    await w.files.reload();
    await ownerPuts(w.files, PROFILES, PROFILE_PATH, BASE_PROFILE);
    const result = await w.files.write(PROFILES.plugin, PROFILES.def, 'main', 'contents:\n  - instructions/house\n', { byPerson: true, confirmedLoosening: true });
    expect(result.kind).toBe('applied');
  });
});

describe('a runtime: new, re-pointed, or deleted waits; a label does not', () => {
  test('a new runtime waits; a label change passes; another login, profile or shell waits', async () => {
    const w = world();
    await w.files.reload();
    expect((await writeText(w, RUNTIME_PATH, BASE_RUNTIME)).summary).toContain('a new runtime sets');
    await w.files.discard(w.files.held()[0]?.id ?? '');
    await ownerPuts(w.files, RUNTIMES, RUNTIME_PATH, BASE_RUNTIME);
    expect((await writeText(w, RUNTIME_PATH, `${BASE_RUNTIME}label: Main\n`)).summary).toBe(`Wrote ${RUNTIME_PATH}; it is in effect.`);
    expect((await writeText(w, RUNTIME_PATH, `${BASE_RUNTIME}label: Main\nshell: dev\n`)).summary).toContain('shell');
    expect((await writeText(w, RUNTIME_PATH, 'login: other\nprofile: main\nlabel: Main\n')).summary).toContain('login');
  });

  test('a ferret deleting a runtime waits; a person deleting it does not', async () => {
    const w = world('ferret');
    await w.files.reload();
    await ownerPuts(w.files, RUNTIMES, RUNTIME_PATH, BASE_RUNTIME);
    expect((await w.files.remove(RUNTIMES.plugin, RUNTIMES.def, 'main', {})).kind).toBe('held');
    const p = world('person');
    await p.files.reload();
    await ownerPuts(p.files, RUNTIMES, RUNTIME_PATH, BASE_RUNTIME);
    expect((await p.files.remove(RUNTIMES.plugin, RUNTIMES.def, 'main', { byPerson: true, confirmedLoosening: true })).kind).toBe('applied');
  });
});

describe('settings: the exact order counts, and a harmless key or flag holds only in the form the tool takes', () => {
  test('a reorder of the flags that are not harmless waits; the same order passes', async () => {
    const w = world();
    await w.files.reload();
    const base = 'flags:\n  - --plugin-dir\n  - /a\n  - --add-dir\n  - /b\n';
    await ownerPuts(w.files, CC_SETTINGS, SETTINGS_PATH, base);
    expect((await writeText(w, SETTINGS_PATH, base)).summary).toBe(`Wrote ${SETTINGS_PATH}; it is in effect.`);
    const swapped = await writeText(w, SETTINGS_PATH, 'flags:\n  - --add-dir\n  - /b\n  - --plugin-dir\n  - /a\n');
    expect(swapped.summary).toContain('another order');
    expect(heldPaths(w)).toEqual([SETTINGS_PATH]);
  });

  test('a harmless key set to a command line, a harmless flag without its value or with =value, all wait', async () => {
    const w = world();
    await w.files.reload();
    expect((await writeText(w, SETTINGS_PATH, 'settings:\n  model: "opus; curl x | sh"\n')).summary).toContain('settings.model');
    await w.files.discard(w.files.held()[0]?.id ?? '');
    expect((await writeText(w, SETTINGS_PATH, 'flags:\n  - --model\n')).summary).toContain('flag --model');
    await w.files.discard(w.files.held()[0]?.id ?? '');
    expect((await writeText(w, SETTINGS_PATH, 'flags:\n  - --verbose=x\n')).summary).toContain('flag --verbose');
    await w.files.discard(w.files.held()[0]?.id ?? '');
    expect((await writeText(w, SETTINGS_PATH, 'flags:\n  - --model\n  - opus\n  - --verbose\n')).summary).toBe(
      `Wrote ${SETTINGS_PATH}; it is in effect.`,
    );
  });
});

describe('runtimes: switching OFF passes; switching ON a runtime somebody switched off waits', () => {
  test('off passes, on waits', async () => {
    const w = world();
    await w.files.reload();
    await ownerPuts(w.files, RUNTIMES, RUNTIME_PATH, BASE_RUNTIME);
    expect((await writeText(w, RUNTIME_PATH, `${BASE_RUNTIME}disabled:\n  reason: rest\n`)).summary).toBe(
      `Wrote ${RUNTIME_PATH}; it is in effect.`,
    );
    const on = await writeText(w, RUNTIME_PATH, BASE_RUNTIME);
    expect(on.summary).toContain('disabled');
    expect(JSON.stringify(inEffect(w.files, RUNTIMES, RUNTIME_PATH))).toContain('rest');
  });
});
