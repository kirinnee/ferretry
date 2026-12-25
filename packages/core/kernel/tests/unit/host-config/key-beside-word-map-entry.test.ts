/**
 * The word as the KEY of a map (`headers: {Authorization: "Bearer …"}`, `env: {OPENAI_KEY: …}`) at the kernel: a NEW write
 * is refused, and the shown text cuts the value but keeps the scheme word. A file in effect keeps every value it has. A
 * file nothing accepted yet has no last good version, and its message does not claim one.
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

function harness(fs = createMemoryHostFs()) {
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [{ plugin: 'mcp', def: mcpDef }],
  });
  return { fs, files, port: files.port('mcp') };
}

const AS_MAP: readonly (readonly [name: string, text: string])[] = [
  ['Authorization', `command: srv\nenv:\n  Authorization: "Bearer ${KEY}"\n`],
  ['Proxy-Authorization', `command: srv\nenv:\n  Proxy-Authorization: "Basic ${KEY}"\n`],
  ['OPENAI_KEY', `command: srv\nenv:\n  OPENAI_KEY: ${KEY}\n`],
];

describe('a NEW write with a key under a map entry the word names is refused', () => {
  for (const [name, text] of AS_MAP) {
    test(`${name}: refused, named by line and key, never by value`, async () => {
      const h = harness();
      await h.files.reload();
      const outcome = await h.port.write(mcpDef, 'srv', text);
      expect(outcome).toMatchObject({ kind: 'refused', reason: 'raw_secret' });
      expect(JSON.stringify(outcome)).not.toContain(KEY);
      if (outcome.kind === 'refused') expect(outcome.issues[0]?.fix).toContain('fy secret set NAME');
    });
  }

  test('a pointer under the same entry is written', async () => {
    const h = harness();
    await h.files.reload();
    const outcome = await h.port.write(
      mcpDef,
      'srv',
      'command: srv\nenv:\n  Authorization: "Bearer ${secret:ACME_TOKEN}"\n',
    );
    expect(outcome.kind).not.toBe('refused');
  });
});

describe('a file in effect with such a key keeps it', () => {
  test('opened by this build as it was accepted: in effect, nothing held', async () => {
    const fs = createMemoryHostFs();
    const [, text] = AS_MAP[0] as (typeof AS_MAP)[number];
    fs.seed(`${HOME}/config/mcp/srv.yaml`, text);
    const state = createStatePort({ home: HOME, pluginId: 'kernel', files: [acceptedConfigFile], fs });
    await state.write(
      acceptedConfigFile,
      { etag: createHash('sha256').update(text).digest('hex'), text, plugin: 'mcp' },
      acceptedName('mcp/srv.yaml'),
    );
    const h = harness(fs);
    await h.files.reload();
    expect(h.port.fileState(mcpDef, 'srv')).toMatchObject({ state: 'ok', inEffect: true });
    expect(h.files.held()).toEqual([]);
  });
});

describe('a hand edit', () => {
  test('of a file nothing accepted yet is refused without a last good version it does not have', async () => {
    const fs = createMemoryHostFs();
    const [, text] = AS_MAP[0] as (typeof AS_MAP)[number];
    fs.seed(`${HOME}/config/mcp/srv.yaml`, text);
    const h = harness(fs);
    await h.files.reload();
    const issue = h.files.status().issues.find(found => found.path === 'mcp/srv.yaml');
    expect(issue?.fix).toContain('fy secret set NAME');
    expect(issue?.fix).not.toContain('last good version');
  });
});

describe('what it shows', () => {
  test('the value of an Authorization entry is cut and the scheme word stays', () => {
    const shown = shownConfigText(openDef, 'open.yaml', `headers:\n  Authorization: "Bearer ${KEY}"\n`, 'fy');
    expect(JSON.stringify(shown)).not.toContain(KEY);
    expect(shown.kind === 'shown' && shown.text.includes(`Bearer ${HIDDEN}`)).toBe(true);
  });

  test('a pointer under it is shown as it is', () => {
    const text = 'headers:\n  Authorization: "Bearer ${secret:ACME_TOKEN}"\n';
    const shown = shownConfigText(openDef, 'open.yaml', text, 'fy');
    expect(shown.kind === 'shown' && shown.text.includes('${secret:ACME_TOKEN}')).toBe(true);
  });
});
