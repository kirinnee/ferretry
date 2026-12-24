/**
 * A KEY BESIDE ITS WORD at the kernel: a text about to be written, or a file that changed on disk, that holds a value
 * after `Authorization: Bearer`, `X-Api-Key:`, `?token=`, `curl -u name:` or `NAME_TOKEN=` is refused when the text in
 * effect does not already hold it. A home made by the build before keeps every file in effect with every value it has.
 *
 * Fake only: every key is made up here, from pieces, and is none.
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { acceptedConfigFile, acceptedName } from '../../../contract/index.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { shownConfigText } from '../../../host/config/shown-text.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { captureLog, HOME, manualClock } from './support.ts';
import { HIDDEN, mcpDef, openDef } from './masked-support.ts';

const KEY = ['Zk3pQ9', 'vLm2Xa', '7TrB4w', 'Hn'].join('');
const OTHER_KEY = ['Hy8cBt', '4Fg6Sd', 'J1uEq2', 'Mp'].join('');

/** The five forms, each as a whole MCP definition. */
const FORMS: readonly (readonly [name: string, text: (key: string) => string])[] = [
  ['Authorization: Bearer', key => `command: srv\nargs:\n  - -H\n  - "Authorization: Bearer ${key}"\n`],
  ['X-Api-Key:', key => `url: https://mcp.acme.example.test/sse\nenv:\n  EXTRA: "X-Api-Key: ${key}"\n`],
  ['?token=', key => `url: https://mcp.acme.example.test/sse?limit=5&token=${key}\n`],
  ['-u name:', key => `command: srv\nargs:\n  - -u\n  - acme:${key}\n`],
  ['NAME_TOKEN=', key => `command: srv\nargs:\n  - -e\n  - ACME_SERVICE_TOKEN=${key}\n`],
];

/** An accepted record exactly as the build before left it: the text, its etag, and the plugin it was accepted for. */
async function seedAccepted(fs: ReturnType<typeof createMemoryHostFs>, path: string, text: string): Promise<void> {
  fs.seed(`${HOME}/config/${path}`, text);
  const state = createStatePort({ home: HOME, pluginId: 'kernel', files: [acceptedConfigFile], fs });
  await state.write(
    acceptedConfigFile,
    { etag: createHash('sha256').update(text).digest('hex'), text, plugin: 'mcp' },
    acceptedName(path),
  );
}

function harness(fs = createMemoryHostFs()) {
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [{ plugin: 'mcp', def: mcpDef }],
  });
  const port = files.port('mcp');
  const disk = (path: string): string | undefined => fs.snapshot().get(`${HOME}/config/${path}`);
  return { fs, files, port, disk };
}

describe('a NEW write that holds a key beside its word is refused', () => {
  for (const [form, text] of FORMS) {
    test(`${form}: refused raw_secret, named by place and line, never by value`, async () => {
      const h = harness();
      await h.files.reload();
      const outcome = await h.port.write(mcpDef, 'srv', text(KEY));
      expect(outcome.kind).toBe('refused');
      if (outcome.kind !== 'refused') return;
      expect(outcome.reason).toBe('raw_secret');
      expect(JSON.stringify(outcome)).not.toContain(KEY);
      expect(outcome.issues[0]?.line).toBeGreaterThan(0);
      expect(outcome.issues[0]?.fix).toContain('fy secret set NAME');
      expect(outcome.issues[0]?.fix).toContain('${secret:NAME}');
      expect(h.disk('mcp/srv.yaml')).toBeUndefined();
    });
  }

  test('a pointer in its place is written', async () => {
    const h = harness();
    await h.files.reload();
    const outcome = await h.port.write(
      mcpDef,
      'srv',
      'command: srv\nargs:\n  - ACME_SERVICE_TOKEN=$ACME_SERVICE_TOKEN\n',
    );
    expect(outcome.kind).toBe('written');
  });
});

describe('a home made by the build before', () => {
  for (const [form, text] of FORMS) {
    test(`${form}: opened by this build, in effect, no held card, no issue`, async () => {
      const fs = createMemoryHostFs();
      await seedAccepted(fs, 'mcp/srv.yaml', text(KEY));
      const h = harness(fs);
      await h.files.reload();
      expect(h.port.fileState(mcpDef, 'srv')).toMatchObject({ state: 'valid', inEffect: true });
      expect(h.files.held()).toEqual([]);
      expect(h.files.status().issues).toEqual([]);
      expect(h.disk('mcp/srv.yaml')).toBe(text(KEY));
    });
  }

  test('an edit of another line of it goes through; the same value kept, moved or not', async () => {
    const fs = createMemoryHostFs();
    const [, text] = FORMS[4] as (typeof FORMS)[number];
    await seedAccepted(fs, 'mcp/srv.yaml', text(KEY));
    const h = harness(fs);
    await h.files.reload();
    const patched = await h.port.write(mcpDef, 'srv', { patch: { note: 'hello' } });
    expect(patched.kind).toBe('written');
    const whole = await h.port.write(mcpDef, 'srv', `${text(KEY)}limit: 3\n`);
    expect(whole.kind).toBe('written');
  });

  test('the value changed to another raw one is refused; replaced by ${secret:NAME} is not refused', async () => {
    const fs = createMemoryHostFs();
    const [, text] = FORMS[4] as (typeof FORMS)[number];
    await seedAccepted(fs, 'mcp/srv.yaml', text(KEY));
    const h = harness(fs);
    await h.files.reload();
    const changed = await h.port.write(mcpDef, 'srv', text(OTHER_KEY));
    expect(changed).toMatchObject({ kind: 'refused', reason: 'raw_secret' });
    const pointer = await h.port.write(mcpDef, 'srv', text('${secret:ACME_TOKEN}'));
    expect(pointer.kind).not.toBe('refused');
  });
});

describe('a hand edit is judged against what was in effect', () => {
  test('a new key in a hand edit: the last good version runs on, and the message names the line and the key', async () => {
    const fs = createMemoryHostFs();
    const clean = 'command: srv\nargs:\n  - --quiet\n';
    await seedAccepted(fs, 'mcp/srv.yaml', clean);
    const h = harness(fs);
    await h.files.reload();
    expect(h.port.collection(mcpDef).get('srv')?.args).toEqual(['--quiet']);
    const [, text] = FORMS[0] as (typeof FORMS)[number];
    fs.seed(`${HOME}/config/mcp/srv.yaml`, text(KEY));
    await h.files.reload();
    expect(h.port.fileState(mcpDef, 'srv')).toMatchObject({ state: 'invalid', inEffect: true });
    expect(h.port.collection(mcpDef).get('srv')?.args).toEqual(['--quiet']);
    const issue = h.files.status().issues.find(found => found.path === 'mcp/srv.yaml');
    expect(issue?.line).toBeGreaterThan(1);
    expect(issue?.message).toContain('Authorization');
    expect(issue?.fix).toContain('last good version');
    expect(issue?.fix).toContain('fy secret set NAME');
    expect(JSON.stringify(h.files.status())).not.toContain(KEY);
  });

  test('a file nothing ever accepted that holds a key is new: not in effect', async () => {
    const fs = createMemoryHostFs();
    const [, text] = FORMS[4] as (typeof FORMS)[number];
    fs.seed(`${HOME}/config/mcp/srv.yaml`, text(KEY));
    const h = harness(fs);
    await h.files.reload();
    expect(h.port.collection(mcpDef).get('srv')).toBeUndefined();
    expect(h.files.status().issues.some(found => found.path === 'mcp/srv.yaml')).toBe(true);
  });
});

describe('what it shows: masked on read, also in a file accepted long ago', () => {
  /** Where a form sits in a definition the app shows: a hook command, an argument, an env value, an address or a header. */
  const PLACES: readonly (readonly [place: string, text: (form: string) => string])[] = [
    ['a hook command', form => `command: "curl -sS ${form}"\n`],
    ['an argument', form => `args:\n  - "${form}"\n`],
    ['an env value', form => `env:\n  ACME_EXTRA: "${form}"\n`],
    ['an address', form => `url: "https://mcp.acme.example.test/sse?limit=5&${form}"\n`],
    ['a header', form => `headers:\n  X-Extra: "${form}"\n`],
  ];
  const SPELLED: readonly string[] = [
    `-H 'Authorization: Bearer ${KEY}'`,
    `-H 'X-Api-Key: ${KEY}'`,
    `token=${KEY}`,
    `-u acme:${KEY}`,
    `ACME_SERVICE_TOKEN=${KEY}`,
  ];
  for (const [place, around] of PLACES) {
    for (const form of SPELLED) {
      // A basic-auth user is no part of an address (its password is another rule): only the other four are asked here.
      if (place === 'an address' && form.startsWith('-u')) continue;
      test(`${place}: ${form.split(KEY)[0]}…`, () => {
        const shown = shownConfigText(openDef, 'open.yaml', around(form.replaceAll('"', "'")), 'fy');
        // Either the value is cut and the rest shown, or the file is withheld whole: never shown with the key in it.
        expect(JSON.stringify(shown)).not.toContain(KEY);
        expect(shown.kind === 'shown' && shown.text.includes(HIDDEN)).toBe(true);
      });
    }
  }
});
