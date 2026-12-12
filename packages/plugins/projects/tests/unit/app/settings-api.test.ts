import { describe, expect, test } from 'bun:test';
import {
  parseSettingsText,
  readProjectSettings,
  renderSettingsText,
  SETTINGS_FILE_NOT_UNDERSTOOD,
  saveProjectSettings,
} from '../../../app/lib/settings-api.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { ProjectSettingsSchema } from '../../../contract/index.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const PATH = `projects/${ID}.yaml`;

/** A client over one file in memory: GET and PUT of `/v1/config/file`, every call written down. */
const fileClient = (initial: { text: string; exists: boolean } = { text: '', exists: false }) => {
  const state = { ...initial, etag: initial.exists ? 'e1' : 'absent' };
  const calls: { route: string; init: unknown }[] = [];
  const client = {
    call: async (
      route: string,
      init?: { query?: { path: string }; body?: { path: string; text: string; etag: string } },
    ) => {
      calls.push({ route, init });
      if (route === 'GET /v1/config/file')
        return { path: init?.query?.path, exists: state.exists, text: state.text, etag: state.etag };
      if (init?.body?.etag !== state.etag)
        throw Object.assign(new Error('the file changed since it was read'), { status: 409 });
      state.text = init.body.text;
      state.exists = true;
      state.etag = `e${calls.length}`;
      return { path: init.body.path, etag: state.etag, outcome: 'applied' };
    },
  } as unknown as ProjectsClient;
  return { client, state, calls };
};

describe('reading the settings text', () => {
  test('reads the two sections, quoted or bare, with comments, and the empty file as no settings', () => {
    const read = parseSettingsText(
      '# my project\ndefaults:\n  runtime: claude-opus  # the usual\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n',
    );
    expect(read.settings).toEqual(
      ProjectSettingsSchema.parse({
        defaults: { runtime: 'claude-opus' },
        setup: { completedAt: '2026-12-12T09:00:00.000Z' },
      }),
    );
    expect(read.header).toEqual(['# my project']);
    expect(parseSettingsText("defaults:\n  runtime: 'a b'\n").settings).toEqual({ defaults: { runtime: 'a b' } });
    for (const empty of ['', '\n', '{}\n', '# only a note\n']) expect(parseSettingsText(empty).settings).toEqual({});
    expect(parseSettingsText('defaults:\n  runtime:\n').settings).toEqual({ defaults: {} });
  });
  test('a file it cannot rewrite whole is refused with one sentence, never half read', () => {
    for (const odd of [
      'defaults: { runtime: x }\n',
      'defaults:\n  runtime: [a, b]\n',
      'defaults:\n  runtime: &anchor x\n',
      'defaults:\n  runtime: x\n  - item\n',
      'runtime: x\n',
      'defaults:\n  runtime: x\nother:\n  key: 1\n',
      'setup:\n  completedAt: "not a time"\n',
      '  indented: first\n',
    ])
      expect(() => parseSettingsText(odd)).toThrow(SETTINGS_FILE_NOT_UNDERSTOOD);
  });
});

describe('writing the settings text', () => {
  test('renders only the keys that hold a value, strings double-quoted, header kept; no settings is `{}`', () => {
    expect(
      renderSettingsText({
        defaults: { runtime: 'claude-opus' },
        setup: { completedAt: '2026-12-12T09:00:00.000Z' } as never,
      }),
    ).toBe('defaults:\n  runtime: "claude-opus"\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n');
    expect(renderSettingsText({ defaults: {} })).toBe('{}\n');
    expect(renderSettingsText({}, ['# note'])).toBe('# note\n{}\n');
    expect(renderSettingsText({ defaults: { runtime: 'a' } }, ['# note'])).toBe('# note\ndefaults:\n  runtime: "a"\n');
  });
  test('what it renders it reads back, and the schema accepts it, including awkward characters', () => {
    for (const runtime of ['claude-opus', 'with "quotes"', 'colon: and #hash', 'ünï']) {
      const settings = ProjectSettingsSchema.parse({
        defaults: { runtime },
        setup: { completedAt: '2026-12-12T09:00:00.000Z' },
      });
      expect(parseSettingsText(renderSettingsText(settings)).settings).toEqual(settings);
    }
  });
});

describe('the settings file through the config routes', () => {
  test('a project with no file has no settings; the first save writes the file against the etag it read', async () => {
    const { client, state, calls } = fileClient();
    expect((await readProjectSettings(client, ID)).settings).toEqual({});

    expect(await saveProjectSettings(client, ID, settings => ({ ...settings, defaults: { runtime: 'codex' } }))).toBe(
      'applied',
    );

    expect(state.text).toBe('defaults:\n  runtime: "codex"\n');
    const put = calls.find(call => call.route === 'PUT /v1/config/file');
    expect(put?.init).toEqual({ body: { path: PATH, text: 'defaults:\n  runtime: "codex"\n', etag: 'absent' } });
    expect(calls.filter(call => call.route === 'PUT /v1/config/file')).toHaveLength(1);
  });
  test('a save changes what it was asked to and keeps the rest and the header comment', async () => {
    const { client, state } = fileClient({ exists: true, text: '# kept\ndefaults:\n  runtime: claude-opus\n' });
    await saveProjectSettings(client, ID, settings => ({
      ...settings,
      setup: { completedAt: '2026-12-12T09:00:00.000Z' as never },
    }));
    expect(state.text).toBe(
      '# kept\ndefaults:\n  runtime: "claude-opus"\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n',
    );
  });
  test('a file that moved between the read and the write is a refusal, not an overwrite', async () => {
    const { client, state } = fileClient({ exists: true, text: 'defaults:\n  runtime: a\n' });
    const racing = {
      call: async (route: string, init?: unknown) => {
        const answer = await (client.call as (r: string, i?: unknown) => Promise<unknown>)(route, init);
        if (route === 'GET /v1/config/file') state.etag = 'moved';
        return answer;
      },
    } as unknown as ProjectsClient;
    await expect(saveProjectSettings(racing, ID, settings => settings)).rejects.toThrow('changed since');
    expect(state.text).toBe('defaults:\n  runtime: a\n');
  });
  test('a file the screen cannot rewrite is never written', async () => {
    const { client, calls } = fileClient({ exists: true, text: 'defaults: { runtime: x }\n' });
    await expect(saveProjectSettings(client, ID, settings => settings)).rejects.toThrow(SETTINGS_FILE_NOT_UNDERSTOOD);
    expect(calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
  });
  test('a change the contract refuses is refused before anything is sent', async () => {
    const { client, calls } = fileClient();
    await expect(saveProjectSettings(client, ID, () => ({ defaults: { runtime: '' } }))).rejects.toThrow();
    expect(calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
  });
  test('a write the daemon holds for the owner says so', async () => {
    const held = {
      call: async (route: string) =>
        route === 'GET /v1/config/file' ? { exists: false, text: '', etag: 'absent' } : { outcome: 'pending' },
    } as unknown as ProjectsClient;
    expect(await saveProjectSettings(held, ID, settings => settings)).toBe('held');
  });
});
