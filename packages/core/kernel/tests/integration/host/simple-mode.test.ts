/**
 * Simple mode (`simple: on` in config/plugins.yaml): the daemon runs only the core and the chat set, every other plugin is
 * off and its routes answer as an off plugin's do, and turning it back off is a loosening held for the owner.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { AdmissionPort, type Admission } from '../../../contract/bound.ts';
import { jsonResponse } from '../../../contract/http.ts';
import { bootHost, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon, route } from '../../../manifest/index.ts';
import { PluginsConfig, pluginsYamlSaysOn } from '../../../plugin.ts';
import { recordingAdmission, request } from '../../unit/host/fixtures.ts';

const homes: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const freshHome = async (): Promise<string> => {
  const parent = await mkdtemp(`${tmpdir()}/fy-simple-`);
  homes.push(parent);
  return `${parent}/home`;
};

const read = (path: string) =>
  route(`GET ${path}`, {
    minimum: 'authenticated',
    caller: 'any',
    audit: { skip: 'test' },
    guard: { none: 'test' },
  });

const implementations = (admission: Admission) => {
  const gate = definePlugin({
    id: 'gate',
    title: 'Gate',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { admission: AdmissionPort },
  });
  const chat = definePlugin({
    id: 'chat',
    title: 'Chat',
    version: '5.0.0',
    api: 5,
    core: false,
    chatSet: true,
    kinds: [],
    actions: { routes: [read('/v1/chat')] },
  });
  const voice = definePlugin({
    id: 'voice',
    title: 'Voice',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    actions: { routes: [read('/v1/voice')] },
  });
  return [
    implementDaemon(gate, { build: () => ({ provides: { admission } }) }),
    implementDaemon(chat, { build: () => ({ routes: { 'GET /v1/chat': async () => jsonResponse({ chat: true }) } }) }),
    implementDaemon(voice, {
      build: () => ({ routes: { 'GET /v1/voice': async () => jsonResponse({ voice: true }) } }),
    }),
  ];
};

const boot = async (home: string, admission: Admission = recordingAdmission()): Promise<RunningHost> => {
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: implementations(admission),
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  running.push(outcome.host);
  return outcome.host;
};

/** A home that exists, with the file written by hand (a hand edit that tightens is in effect at once). */
const bootWith = async (text: string): Promise<RunningHost> => {
  const home = await freshHome();
  await (await boot(home)).stop();
  running.splice(0);
  await writeFile(`${home}/config/plugins.yaml`, text);
  return boot(home);
};

const body = (response: { body: string }): unknown => JSON.parse(response.body);

describe('simple mode (`simple: on`)', () => {
  test('without it every plugin runs', async () => {
    const host = await boot(await freshHome());
    const listed = body(await host.dispatch(request('GET', '/v1/plugins'))) as { simpleMode?: true };
    expect('simpleMode' in listed).toBe(false);
    expect(host.plugins.get('chat')?.status).toBe('serving');
    expect((await host.dispatch(request('GET', '/v1/voice'))).status).toBe(200);
  });

  test('keeps the core and the chat set, and turns every other plugin off', async () => {
    const host = await bootWith('simple: on\n');
    expect(host.plugins.get('gate')?.status).toBe('serving');
    expect(host.plugins.get('chat')?.status).toBe('serving');
    expect(host.plugins.get('voice')?.status).toBe('off');
    expect((await host.dispatch(request('GET', '/v1/chat'))).status).toBe(200);
    // an off plugin's routes answer as an off plugin's do: not mounted, and the inventory says off
    expect((await host.dispatch(request('GET', '/v1/voice'))).status).toBe(404);
    const seen = body(await host.dispatch(request('GET', '/v1/plugins'))) as { plugins: { id: string; on: boolean }[] };
    expect(Object.fromEntries(seen.plugins.map(plugin => [plugin.id, plugin.on]))).toMatchObject({
      gate: true,
      chat: true,
      voice: false,
    });
    // …and says it is in simple mode, which is how the app knows to leave out the UI of a chat-set plugin that asks
    expect((seen as { simpleMode?: true }).simpleMode).toBe(true);
  });

  test('a plugin’s own `on` line cannot bring it back, and a chat-set plugin’s own `off` line cannot take it away', async () => {
    const host = await bootWith('simple: on\nplugins:\n  voice: on\n  chat: off\n');
    expect(host.plugins.get('voice')?.status).toBe('off');
    expect(host.plugins.get('chat')?.status).toBe('serving');
  });

  test('`simple: off` is the same as absent', async () => {
    const host = await bootWith('simple: off\n');
    expect(host.plugins.get('voice')?.status).toBe('serving');
  });

  test('turning it off is held for the owner and the tighter version stays in effect', async () => {
    const home = await freshHome();
    const judge = {
      ...recordingAdmission(),
      judgeConfigAccess: () => ({ allowed: true, mayLoosen: false }),
    } as Admission;
    await (await boot(home, judge)).stop();
    running.splice(0);
    await writeFile(`${home}/config/plugins.yaml`, 'simple: on\n');
    const host = await boot(home, judge);
    const put = body(
      await host.dispatch(
        request('PUT', '/v1/config/file', { body: JSON.stringify({ path: 'plugins.yaml', text: 'simple: off\n' }) }),
      ),
    ) as { outcome: string; pending?: { changes: string[] } };
    expect(put.outcome).toBe('pending');
    expect(put.pending?.changes.join(' ')).toContain('simple mode off');
    await host.stop();
    running.splice(0);
    expect((await boot(home, judge)).plugins.get('voice')?.status).toBe('off');
  });
});

describe('the simple-mode rules, as pure functions', () => {
  test('pluginsYamlSaysOn: the chat set is on, everything else off, whatever the lines say', () => {
    expect(pluginsYamlSaysOn({ simple: 'on', plugins: {} }, 'voice')).toBe(false);
    expect(pluginsYamlSaysOn({ simple: 'on', plugins: { voice: 'on' } }, 'voice')).toBe(false);
    expect(pluginsYamlSaysOn({ simple: 'on', plugins: { chat: 'off' } }, 'chat', true)).toBe(true);
    expect(pluginsYamlSaysOn({ simple: 'off', plugins: {} }, 'voice')).toBe(true);
    expect(pluginsYamlSaysOn({ plugins: {} }, 'voice', true)).toBe(true);
  });

  test('PluginsConfig: turning simple mode off (or removing the line) loosens; turning it on does not', () => {
    const words = 'turns simple mode off (every plugin starts again)';
    expect(PluginsConfig.loosens({ simple: 'on', plugins: {} }, { simple: 'off', plugins: {} })).toEqual([words]);
    expect(PluginsConfig.loosens({ simple: 'on', plugins: {} }, { plugins: {} })).toEqual([words]);
    expect(PluginsConfig.loosens({ plugins: {} }, { simple: 'on', plugins: {} })).toEqual([]);
    expect(PluginsConfig.loosens(undefined, { simple: 'on', plugins: {} })).toEqual([]);
  });
});
