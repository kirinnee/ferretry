import { describe, expect, test } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import {
  type FileBrowserDeps,
  sessionFilesystemRoutes,
} from '../../../../../daemon/lib/runtime/mounts/session-filesystem.ts';
import { AGENT_READ_FENCE, SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { refusalOf } from '../../support/calls.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';
import { FakeRootPinner, FakeSessionGit, treeOf } from '../../session/filesystem/support.ts';

// Synthetic values only. Check booleans/refusal codes so assertions never print file contents.
const VALUE = 'fixture-é-🔐-credential-431432';
const FILE = 'GET /v1/ferrets/:ferretId/fs/file';
const MEDIA = 'GET /v1/ferrets/:ferretId/fs/media';

function fixture(bytes: Buffer, values: readonly string[], agent = false, name = 'sample.mp4') {
  const filesystem = new SessionFilesystem(
    new FakeRootPinner({ tree: treeOf([name, { type: 'file', bytes }]) }),
    new FakeSessionGit({ isTracked: () => true, readHeadBlob: () => ({ bytes, size: bytes.length }) }),
  );
  const reach: FileBrowserDeps['reach'] = async () => ({
    id: 'synthetic-file-guard',
    cwd: '/synthetic/work',
    ...(agent ? { fence: AGENT_READ_FENCE } : {}),
  });
  const routes = sessionFilesystemRoutes({
    filesystem,
    media: () => filesystem,
    reach,
    redaction: new FakeRedaction(new Map(values.map((value, at) => [`VALUE_${at}` as never, value]))),
  });
  return {
    media: async () => await routes[MEDIA](requestOf({ query: { name } })),
    file: async (base64 = true, head = false) =>
      await routes[FILE](
        requestOf({ query: { path: name, ...(base64 ? { format: 'base64' } : {}), ...(head ? { rev: 'head' } : {}) } }),
      ),
  };
}

function utf16(text: string, bigEndian: boolean, bom: boolean): Buffer {
  const bytes = Buffer.from(`${bom ? '\uFEFF' : ''}${text}`, 'utf16le');
  return bigEndian ? bytes.swap16() : bytes;
}

describe('V-B37 workspace file guard', () => {
  for (const agent of [false, true]) {
    for (const head of [false, true]) {
      test(`non-UTF-8 text is withheld before decoding, agent=${agent}, head=${head}`, async () => {
        const value = 'fixture-é-credential-431432';
        for (const bytes of [Buffer.from(value, 'latin1'), Buffer.concat([Buffer.from([0xff]), Buffer.from(value)])]) {
          const response = await fixture(bytes, [value], agent, 'notes.txt').file(false, head);
          expect(response.status).toBe(200);
          const body = jsonOf<{ binary?: boolean; content?: string; base64?: string }>(response);
          expect(body.binary).toBe(true);
          expect(body.content).toBeUndefined();
          expect(body.base64).toBeUndefined();
        }
      });

      test(`a registered leading UTF-8 BOM is guarded before decoding, agent=${agent}, head=${head}`, async () => {
        for (const value of [`\uFEFF${VALUE}`, '\uFEFFx']) {
          const subject = fixture(Buffer.from(value), [value], agent, 'notes.txt');
          if (agent) {
            expect(await refusalOf(subject.file(false, head))).toEqual({ code: 'holds_secret', status: 403 });
          } else {
            const response = await subject.file(false, head);
            expect(response.status).toBe(200);
            const body = jsonOf<{ content: string; redacted?: boolean }>(response);
            expect(body.redacted).toBe(true);
            expect(body.content.includes(value.slice(1))).toBe(false);
          }
        }
      });
    }
  }

  test('E-431 binary base64 previews ignore incidental short values but still refuse credentials', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0x79, 0xff]);
    for (const agent of [false, true]) {
      const response = await fixture(bytes, ['y'], agent).file();
      expect(response.status).toBe(200);
      const body = jsonOf<{ base64: string; redacted?: boolean }>(response);
      expect(Buffer.from(body.base64 ?? '', 'base64').equals(bytes)).toBe(true);
      expect(body.redacted).toBeUndefined();
      const withCredential = Buffer.concat([bytes, Buffer.from(VALUE)]);
      expect(await refusalOf(fixture(withCredential, ['y', VALUE], agent).file())).toEqual({
        code: 'holds_secret',
        status: 403,
      });
    }
  });

  test('E-431 the preview floor follows binary content and media types, while ordinary base64 text keeps short masks', async () => {
    for (const [name, bytes] of [
      ['sample.bin', Buffer.from([0xff, 0x79])],
      ['sample.bin', Buffer.from([0, 0x79])],
      ['sample.mp4', Buffer.from('y')],
    ] as const) {
      const response = await fixture(bytes, ['y'], false, name).file();
      expect(response.status).toBe(200);
      expect(Buffer.from(jsonOf<{ base64: string }>(response).base64, 'base64').equals(bytes)).toBe(true);
    }
    const response = await fixture(Buffer.from('y'), ['y'], false, 'notes.txt').file();
    const body = jsonOf<{ base64: string; redacted?: boolean }>(response);
    expect(body.redacted).toBe(true);
    expect(Buffer.from(body.base64, 'base64').toString()).toBe('*');
    expect(await refusalOf(fixture(Buffer.from('y'), ['y'], true, 'notes.txt').file())).toEqual({
      code: 'holds_secret',
      status: 403,
    });
  });

  test('E-431 identical media stays byte-exact with an incidental one-byte vault match', async () => {
    const bytes = Buffer.from([0xff, 0x78, 0x00, 0x61, 0x78, 0x80]);
    const without = await fixture(bytes, []).media();
    const withMatch = await fixture(bytes, ['x']).media();
    expect(without.status).toBe(200);
    expect(withMatch.status).toBe(200);
    expect(Buffer.from(withMatch.bytes ?? []).equals(bytes)).toBe(true);
  });

  test('E-431 adjacent short matches do not become a credential-length match', async () => {
    const bytes = Buffer.concat([Buffer.from([0xff]), Buffer.from('x'.repeat(32))]);
    expect((await fixture(bytes, ['x']).media()).status).toBe(200);
  });

  test('full UTF-8 credentials stay masked in text and refused in media-labelled bytes', async () => {
    const bytes = Buffer.from(`key=${VALUE}\n`);
    const subject = fixture(bytes, [VALUE]);
    const response = jsonOf<{ content: string; redacted?: boolean }>(await subject.file(false));
    expect(response.redacted).toBe(true);
    expect(response.content.includes(VALUE)).toBe(false);
    expect(await refusalOf(subject.media())).toEqual({ code: 'holds_secret', status: 403 });
    expect(await refusalOf(fixture(bytes, [VALUE], true).file(false))).toEqual({ code: 'holds_secret', status: 403 });
  });

  test('credential coverage survives asterisks and overlapping one-byte matches', async () => {
    const value = 'xxxx***x-credential-fixture';
    const bytes = Buffer.concat([Buffer.from([0xff]), Buffer.from(value)]);
    expect(await refusalOf(fixture(bytes, ['x', value]).media())).toEqual({ code: 'holds_secret', status: 403 });
    // A credential-length fragment registered by the redactor remains guarded too.
    expect(await refusalOf(fixture(Buffer.from(value.slice(0, 8)), [value.slice(0, 8)]).media())).toEqual({
      code: 'holds_secret',
      status: 403,
    });
  });

  for (const bigEndian of [false, true]) {
    for (const bom of [false, true]) {
      for (const value of [VALUE, '合成假設測試私有密碼']) {
        test(`E-432 UTF-16 ${bigEndian ? 'BE' : 'LE'}, BOM=${bom}, non-ASCII-only=${value !== VALUE} never leaves raw`, async () => {
          const bytes = utf16(value, bigEndian, bom);
          const subject = fixture(bytes, [value]);
          expect(await refusalOf(subject.file())).toEqual({ code: 'holds_secret', status: 403 });
          expect(await refusalOf(subject.media())).toEqual({ code: 'holds_secret', status: 403 });
          expect(await refusalOf(fixture(bytes, [value], true).file())).toEqual({ code: 'holds_secret', status: 403 });
        });
      }
    }
  }

  test('E-432 invalid UTF-8 around a non-ASCII UTF-8 credential cannot hide it', async () => {
    const bytes = Buffer.concat([Buffer.from([0xff]), Buffer.from(VALUE), Buffer.from([0xfe])]);
    expect(await refusalOf(fixture(bytes, [VALUE]).file())).toEqual({ code: 'holds_secret', status: 403 });
    expect(await refusalOf(fixture(bytes, [VALUE]).media())).toEqual({ code: 'holds_secret', status: 403 });
  });

  test('UTF-16 media matches at an odd offset too, and innocent encoded bytes remain unchanged', async () => {
    const bytes = Buffer.concat([Buffer.from([0x80]), utf16(VALUE, true, false)]);
    expect(await refusalOf(fixture(bytes, [VALUE]).media())).toEqual({ code: 'holds_secret', status: 403 });
    expect(await refusalOf(fixture(bytes, [VALUE]).file())).toEqual({ code: 'holds_secret', status: 403 });
    const innocent = utf16('合成普通文件', true, true);
    const response = await fixture(innocent, [VALUE]).file();
    const body = jsonOf<{ base64: string }>(response);
    expect(Buffer.from(body.base64, 'base64').equals(innocent)).toBe(true);
  });

  test('UTF-16 line-ending variants and an ASCII mask cannot hide another encoded credential', async () => {
    const value = 'fixture-first-line\nfixture-second-line';
    const bytes = utf16(value.replaceAll('\n', '\r\n'), false, false);
    expect(await refusalOf(fixture(bytes, [value]).media())).toEqual({ code: 'holds_secret', status: 403 });
    const mixed = Buffer.concat([Buffer.from([0xff]), Buffer.from(`synthetic-ascii-token ${VALUE}`)]);
    expect(await refusalOf(fixture(mixed, ['synthetic-ascii-token', VALUE]).file())).toEqual({
      code: 'holds_secret',
      status: 403,
    });
  });

  test('UTF-16 that is also valid UTF-8 and has no NUL cannot leave through the ordinary text route', async () => {
    const value = '䅁䉂䍃䑄䕅䙆䝇䡈';
    for (const bigEndian of [false, true]) {
      const subject = fixture(utf16(value, bigEndian, false), [value]);
      expect(await refusalOf(subject.file(false))).toEqual({ code: 'holds_secret', status: 403 });
    }
  });

  test('a short ASCII match cannot hide a longer non-ASCII credential in invalid UTF-8', async () => {
    const bytes = Buffer.concat([Buffer.from([0xff]), Buffer.from(VALUE)]);
    expect(await refusalOf(fixture(bytes, ['x', VALUE]).file())).toEqual({ code: 'holds_secret', status: 403 });
  });

  test('UTF-16 decoding preserves a BOM that belongs to the registered value', async () => {
    const value = `\uFEFF${VALUE}`;
    for (const bigEndian of [false, true]) {
      const subject = fixture(utf16(value, bigEndian, false), [value]);
      expect(await refusalOf(subject.file())).toEqual({ code: 'holds_secret', status: 403 });
      expect(await refusalOf(subject.media())).toEqual({ code: 'holds_secret', status: 403 });
    }
  });
});
