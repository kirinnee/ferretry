import { describe, expect, test } from 'bun:test';
import {
  parseSettingsText,
  readProjectSettings,
  renderSettingsText,
  SETTINGS_FILE_NOT_UNDERSTOOD,
  saveHomeProfile,
  saveMergeSetting,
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
  test('writes only the keys that hold a value, strings double-quoted; no settings is `{}`, notes kept', () => {
    expect(
      renderSettingsText({
        defaults: { runtime: 'claude-opus' },
        setup: { completedAt: '2026-12-12T09:00:00.000Z' } as never,
      }),
    ).toBe('defaults:\n  runtime: "claude-opus"\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n');
    expect(renderSettingsText({ defaults: {} })).toBe('{}\n');
    expect(renderSettingsText({}, '# note\n')).toBe('# note\n{}\n');
    expect(renderSettingsText({ defaults: { runtime: 'a' } }, '# note\n{}\n')).toBe(
      '# note\ndefaults:\n  runtime: "a"\n',
    );
  });
  test('what it writes it reads back, and the schema accepts it, including awkward characters', () => {
    for (const runtime of ['claude-opus', 'with "quotes"', 'colon: and #hash', 'ünï']) {
      const settings = ProjectSettingsSchema.parse({
        defaults: { runtime },
        setup: { completedAt: '2026-12-12T09:00:00.000Z' },
      });
      expect(parseSettingsText(renderSettingsText(settings)).settings).toEqual(settings);
    }
  });
  test('every comment and line the person wrote stays; only the changed key moves', () => {
    const input =
      '# top\ndefaults:\n  # my favourite runtime, do not change\n  runtime: "claude-opus" # pinned\nsetup:\n  completedAt: "2026-01-01T00:00:00.000Z"\n';
    const settings = ProjectSettingsSchema.parse({
      defaults: { runtime: 'claude-opus' },
      setup: { completedAt: '2026-12-12T09:00:00.000Z' },
    });
    expect(renderSettingsText(settings, input)).toBe(
      '# top\ndefaults:\n  # my favourite runtime, do not change\n  runtime: "claude-opus" # pinned\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n',
    );
    // a changed value keeps its trailing note; a bare or single-quoted value that did not change is left as written
    expect(renderSettingsText({ defaults: { runtime: 'codex' } }, "defaults:\n  runtime: 'a #b' # why\n")).toBe(
      'defaults:\n  runtime: "codex" # why\n',
    );
    expect(renderSettingsText({ defaults: { runtime: 'a' } }, 'defaults:\n  runtime: a # same\n')).toBe(
      'defaults:\n  runtime: a # same\n',
    );
  });
  test('a key missing from a section that is already there goes under that section, notes kept', () => {
    const input =
      '# top\ndefaults: # section\n  # about the runtime\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n';
    expect(
      renderSettingsText(
        ProjectSettingsSchema.parse({
          defaults: { runtime: 'a' },
          setup: { completedAt: '2026-12-12T09:00:00.000Z' },
        }),
        input,
      ),
    ).toBe(
      '# top\ndefaults: # section\n  runtime: "a"\n  # about the runtime\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n',
    );
  });
  test('a missing key goes at the end of its section, a missing section at the end; a removed key goes alone', () => {
    const input = '# top\ndefaults:\n  # keep\n  runtime: a\n\n# after\n';
    expect(
      renderSettingsText(
        ProjectSettingsSchema.parse({ defaults: { runtime: 'a' }, setup: { completedAt: '2026-12-12T09:00:00.000Z' } }),
        input,
      ),
    ).toBe('# top\ndefaults:\n  # keep\n  runtime: a\n\n# after\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n');
    expect(
      renderSettingsText(
        { setup: { completedAt: '2026-12-12T09:00:00.000Z' } as never },
        'defaults:\n  # keep\n  runtime: a\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n',
      ),
    ).toBe('  # keep\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n');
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
      '# kept\ndefaults:\n  runtime: claude-opus\nsetup:\n  completedAt: "2026-12-12T09:00:00.000Z"\n',
    );
  });
  test('the merge setting is written under consent, beside the runtime, and read back', async () => {
    const { client, state } = fileClient({ exists: true, text: 'defaults:\n  runtime: claude-opus\n' });
    expect(await saveMergeSetting(client, ID, 'never')).toBe('applied');
    expect(state.text).toContain('runtime: claude-opus');
    expect((await readProjectSettings(client, ID)).settings.consent).toEqual({ merge: 'never' });
    expect(await saveMergeSetting(client, ID, 'ask')).toBe('applied');
    expect((await readProjectSettings(client, ID)).settings.consent).toEqual({ merge: 'ask' });
  });
  test('a merge setting the daemon holds for the owner says held', async () => {
    const { client } = fileClient();
    const holding = {
      call: async (route: string, init?: unknown) => {
        const answer = (await (client.call as (r: string, i?: unknown) => Promise<unknown>)(route, init)) as object;
        return route === 'GET /v1/config/file' ? answer : { ...answer, outcome: 'pending' };
      },
    } as unknown as ProjectsClient;
    expect(await saveMergeSetting(holding, ID, 'always')).toBe('held');
  });
  test('saving twice keeps every comment in place and touches only the changed key', async () => {
    const text =
      '# top\ndefaults:\n  # my favourite runtime, do not change\n  runtime: "claude-opus" # pinned\nsetup:\n  # when setup finished\n  completedAt: "2026-01-01T00:00:00.000Z" # first\n# bottom\n';
    const { client, state } = fileClient({ exists: true, text });
    await saveProjectSettings(client, ID, settings => ({
      ...settings,
      setup: { completedAt: '2026-12-12T09:00:00.000Z' as never },
    }));
    const once = text.replace('2026-01-01T00:00:00.000Z', '2026-12-12T09:00:00.000Z');
    expect(state.text).toBe(once);
    await saveProjectSettings(client, ID, settings => ({ ...settings, defaults: { runtime: 'codex' } }));
    expect(state.text).toBe(once.replace('"claude-opus"', '"codex"'));
    for (const note of [
      '# top',
      '# my favourite runtime, do not change',
      '# pinned',
      '# when setup finished',
      '# first',
      '# bottom',
    ])
      expect(state.text).toContain(note);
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

describe('the repo order in the settings text', () => {
  const TEXT = '# mine\nrepos:\n  order:\n    - o/zinc\n    - "o/argon"  # then this\ndefaults:\n  runtime: x\n';

  test('reads the list under a key, and refuses a list item with nothing to belong to or an empty one', () => {
    expect(parseSettingsText(TEXT).settings).toEqual({
      repos: { order: ['o/zinc', 'o/argon'] },
      defaults: { runtime: 'x' },
    });
    for (const odd of ['repos:\n  - o/a\n', '- o/a\n', 'repos:\n  order:\n    -\n'])
      expect(() => parseSettingsText(odd)).toThrow(SETTINGS_FILE_NOT_UNDERSTOOD);
  });

  test('a save of another section keeps every line of the list and its notes', () => {
    const settings = parseSettingsText(TEXT).settings;
    const text = renderSettingsText({ ...settings, defaults: { runtime: 'y' } }, TEXT);
    expect(text).toBe(TEXT.replace('runtime: x', 'runtime: "y"'));
  });
});

describe('the home profile (a browser profile name)', () => {
  test('is written under browser, beside the rest, read back, and taken away by an empty name', async () => {
    const { client, state } = fileClient({ exists: true, text: 'defaults:\n  runtime: claude-opus\n' });
    expect(await saveHomeProfile(client, ID, ' work ')).toBe('applied');
    expect(state.text).toBe('defaults:\n  runtime: claude-opus\nbrowser:\n  homeProfile: "work"\n');
    expect((await readProjectSettings(client, ID)).settings.browser).toEqual({ homeProfile: 'work' });
    expect(await saveHomeProfile(client, ID, 'other')).toBe('applied');
    expect(state.text).toContain('homeProfile: "other"');
    expect(await saveHomeProfile(client, ID, '')).toBe('applied');
    expect(state.text).toBe('defaults:\n  runtime: claude-opus\n');
    expect((await readProjectSettings(client, ID)).settings.browser).toBeUndefined();
  });
  test('an empty name on a file with no browser section writes nothing new', async () => {
    const { client, state } = fileClient();
    await saveHomeProfile(client, ID, '');
    expect(state.text).toBe('{}\n');
  });
});
