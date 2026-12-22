import { describe, expect, test } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { FerretFileEndpoints } from '../../../../../contract/file-save.ts';
import {
  type FileBrowserDeps,
  sessionFilesystemRoutes,
} from '../../../../../daemon/lib/runtime/mounts/session-filesystem.ts';
import { redactedDiffText } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { redactedFile } from '../../../../../daemon/lib/session/filesystem/redacted-file.ts';
import { type SessionFileWriter, SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';
import { FakeRootPinner, FakeSessionGit, textFile, treeOf } from '../../session/filesystem/support.ts';

/**
 * The Files page shows file text with the same masking as the settings entries, and a save made from what it showed
 * never writes the placeholder over the real value. The places walked are THREE, named by hand: the read, the diff and
 * the save; a place added later has to be added here. This page reads a bare hash and a UUID as masked, as it always
 * did. Fake values only.
 */
void FerretFileEndpoints;
const READ = 'GET /v1/ferrets/:ferretId/fs/file';
const SAVE = 'PUT /v1/ferrets/:ferretId/fs/file';

/** One planted fake value per text: each is read by the settings masking rule and by no vault. */
const PLANTED: Readonly<Record<string, { readonly value: string; readonly text: string }>> = {
  first: { value: 'Zk3pQ9vXw2LmN7rT', text: 'env:\n  iv: Zk3pQ9vXw2LmN7rT\n' },
  second: {
    value: 'Hy8cBt4Fg6SdJ1uEaQ5wRpZk3pQ9vXw2LmN7rTc',
    text: 'env:\n  ciphertext: Hy8cBt4Fg6SdJ1uEaQ5wRpZk3pQ9vXw2LmN7rTc\n',
  },
  third: { value: 'Zk3pQ9vXw2LmN7rTHy8cBt4Fg6SdJ1uEaQ5wRp', text: 'note: Zk3pQ9vXw2LmN7rTHy8cBt4Fg6SdJ1uEaQ5wRp\n' },
};

/** Values that stay readable on this page: a model name, a path, a URL with no credentials, ordinary words. */
const READABLE = [
  'claude-opus-5-5',
  '/home/someone/.config/ferretry/config/host.yaml',
  'https://example.org/docs/page',
  'ordinary words in a short note',
] as const;

function mount(text: string) {
  const written: Uint8Array[] = [];
  const writer: SessionFileWriter = {
    replace: async (_rel, bytes) => {
      written.push(bytes);
    },
  };
  const filesystem = new SessionFilesystem(
    new FakeRootPinner({ tree: treeOf(['a.txt', textFile(text)]) }),
    new FakeSessionGit({}),
    undefined,
    undefined,
    writer,
  );
  const reach: FileBrowserDeps['reach'] = async () => ({ id: 'f1', cwd: '/work' });
  const routes = sessionFilesystemRoutes({ filesystem, reach, redaction: new FakeRedaction(new Map()) });
  return {
    written,
    read: async () => jsonOf<Record<string, unknown>>(await routes[READ](requestOf({ query: { path: 'a.txt' } }))),
    save: async (body: unknown) =>
      await routes[SAVE](requestOf({ method: 'PUT', params: { ferretId: 'f1' }, query: { path: 'a.txt' }, body })),
  };
}

const scoped = <T>(work: (scope: Parameters<Parameters<FakeRedaction['read']>[0]>[0]) => Promise<T>) =>
  new FakeRedaction(new Map()).read(work);

describe('the Files page applies the settings masking rule', () => {
  for (const [which, { value, text }] of Object.entries(PLANTED)) {
    test(`the read of the ${which} text hides the value`, async () => {
      const body = await mount(text).read();
      expect(JSON.stringify(body).includes(value)).toBe(false);
      expect(body.readOnly).toBe('masked');
      expect(body.version).toBeUndefined();
    });

    test(`the diff of the ${which} text hides the value`, async () => {
      const diff = `@@ -0,0 +1,2 @@\n+${text.split('\n').join('\n+')}`;
      const shown = await scoped(scope => redactedDiffText(diff, scope));
      expect(shown.includes(value)).toBe(false);
    });

    test(`the save made from the ${which} read is refused and writes nothing`, async () => {
      const subject = mount(text);
      const body = await subject.read();
      const error = (await subject
        .save({ content: String(body.content), version: '0'.repeat(64) })
        .catch((caught: unknown) => caught)) as { status: number; code: string };
      expect([error.status, error.code]).toEqual([403, 'holds_secret']);
      expect(subject.written).toEqual([]);
    });
  }

  test('ordinary values stay readable and the file stays editable', async () => {
    const text = `${READABLE.map(value => `item: ${value}`).join('\n')}\n`;
    const body = await mount(text).read();
    expect(body.content).toBe(text);
    expect(body.readOnly).toBeUndefined();
    expect(typeof body.version).toBe('string');
    expect((await scoped(scope => redactedFile(text, scope))).covered).toBe(false);
  });
});

describe('ids and hashes follow the one rule on the Files page', () => {
  for (const id of [
    'd6eb30baf28ea7d65b69c3e0c0212a280ffa48ce',
    '3f2b8c1e9a7d4056b1c2e3f4a5968778899aabbccddeeff00112233445566778',
    '0b6c1a52-9f0e-4d7a-8c3b-5e2f1a9d7c40',
  ])
    test(`the read of an id of ${id.length} characters is masked as the settings entries are`, async () => {
      const body = await mount(`item: ${id}\n`).read();
      expect(JSON.stringify(body).includes(id)).toBe(false);
      expect(body.readOnly).toBe('masked');
    });
});

describe('a source file that names a sealed field stays readable and editable', () => {
  for (const line of [
    'iv: Uint8Array;',
    'ciphertext: Uint8Array',
    'ciphertext: Base64Schema',
    'iv: initializationVector,',
    'iv: InitializationVector;',
    'const iv = 12;',
  ])
    test(`the read of "${line}" is not masked`, async () => {
      const text = `type Sealed = {\n  ${line}\n};\n`;
      const body = await mount(text).read();
      expect(body.content).toBe(text);
      expect(body.readOnly).toBeUndefined();
      expect(typeof body.version).toBe('string');
    });
});

describe('a sealed field name in front of another assignment', () => {
  test('a chained assignment still hides the last value', async () => {
    const value = 'Zk3pQ9vXw2LmN7rT';
    const body = await mount(`iv = Database16Password = "${value}"\n`).read();
    expect(JSON.stringify(body).includes(value)).toBe(false);
    expect(body.readOnly).toBe('masked');
  });
});

describe('a quoted value of a sealed field is a literal', () => {
  for (const line of ['iv: "initializationVector"', "ciphertext: 'InitializationVector'"])
    test(`the read of ${line} is masked as a value`, async () => {
      const body = await mount(`${line}\n`).read();
      expect(JSON.stringify(body).includes('nitializationVector')).toBe(false);
      expect(body.readOnly).toBe('masked');
    });
});
