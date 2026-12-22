import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import { FerretFileEndpoints, SAVE_MAX_BODY_BYTES, SAVE_MAX_BYTES } from '../../../../../contract/file-save.ts';
import {
  type FileBrowserDeps,
  sessionFilesystemRoutes,
} from '../../../../../daemon/lib/runtime/mounts/session-filesystem.ts';
import {
  AGENT_READ_FENCE,
  MAX_FILE_BYTES,
  type SessionFileWriter,
  SessionFilesystem,
} from '../../../../../daemon/lib/session/filesystem/index.ts';
import { refusalOf } from '../../support/calls.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';
import { FakeRootPinner, FakeSessionGit, type FakeNode, textFile, treeOf } from '../../session/filesystem/support.ts';

/** The read's `version`/`readOnly` and the save route, through the real routes over a fake tree. Values are synthetic. */
const READ = 'GET /v1/ferrets/:ferretId/fs/file';
const SAVE = 'PUT /v1/ferrets/:ferretId/fs/file';
const SECRET = 'fixture-credential-8842-longer';
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const OLD = 'alpha\nbeta\n';

function mount(node: FakeNode, options: { agent?: boolean; secrets?: readonly string[] } = {}) {
  const written: Uint8Array[] = [];
  const writer: SessionFileWriter = {
    replace: async (_rel, bytes) => {
      written.push(bytes);
    },
  };
  const filesystem = new SessionFilesystem(
    new FakeRootPinner({ tree: treeOf(['a.txt', node]) }),
    new FakeSessionGit({ readHeadBlob: () => ({ bytes: new TextEncoder().encode(OLD), size: OLD.length }) }),
    undefined,
    undefined,
    writer,
  );
  const reach: FileBrowserDeps['reach'] = async () => ({
    id: 'f1',
    cwd: '/work',
    ...(options.agent === true ? { fence: AGENT_READ_FENCE } : {}),
  });
  const routes = sessionFilesystemRoutes({
    filesystem,
    reach,
    redaction: new FakeRedaction(new Map((options.secrets ?? []).map((value, at) => [`V${at}` as never, value]))),
  });
  return {
    written,
    readCall: (query: Record<string, string> = {}) => routes[READ](requestOf({ query: { path: 'a.txt', ...query } })),
    read: async (query: Record<string, string> = {}) =>
      jsonOf<Record<string, unknown>>(await routes[READ](requestOf({ query: { path: 'a.txt', ...query } }))),
    save: async (body: unknown, query: Record<string, string> = {}) =>
      await routes[SAVE](
        requestOf({ method: 'PUT', params: { ferretId: 'f1' }, query: { path: 'a.txt', ...query }, body }),
      ),
  };
}

describe('GET fs/file — the version a person may save from', () => {
  test('a person reads the sha-256 of the exact bytes; an agent, a head read and a base64 read get none', async () => {
    const subject = mount(textFile(OLD));
    expect((await subject.read()).version).toBe(sha(OLD));
    expect((await subject.read({ rev: 'head' })).version).toBeUndefined();
    expect((await subject.read({ format: 'base64' })).version).toBeUndefined();
    expect((await mount(textFile(OLD), { agent: true }).read()).version).toBeUndefined();
  });

  test('a file with a vault value is read-only `masked` and no hash of it leaves', async () => {
    const body = await mount(textFile(`key=${SECRET}\n`), { secrets: [SECRET] }).read();
    expect(body.version).toBeUndefined();
    expect(body.readOnly).toBe('masked');
    expect(JSON.stringify(body).includes(SECRET)).toBe(false);
  });

  test('a file that is not text, too large, or has a second name says why it has no version', async () => {
    const cases: readonly [FakeNode, string][] = [
      [{ type: 'file', bytes: new Uint8Array([0x61, 0, 0x62]) }, 'not-text'],
      [textFile(OLD, { size: MAX_FILE_BYTES + 1 }), 'too-large'],
      [textFile(OLD, { links: 2 }), 'linked'],
    ];
    for (const [node, reason] of cases) {
      const body = await mount(node).read();
      expect(body.readOnly).toBe(reason);
      expect(body.version).toBeUndefined();
    }
  });
});

describe('GET fs/file?known= — "has it changed?"', () => {
  test('the version the caller holds answers { unchanged, version } and no text; any other version answers the file', async () => {
    const subject = mount(textFile(OLD));
    expect(await subject.read({ known: sha(OLD) })).toEqual({ unchanged: true, version: sha(OLD) });
    const other = await subject.read({ known: sha('something else') });
    expect([other.content, other.version]).toEqual([OLD, sha(OLD)]);
  });

  test('a masked file answers exactly as without known: masked, no version, never unchanged, no hash of it', async () => {
    const text = `key=${SECRET}\n`;
    const subject = mount(textFile(text), { secrets: [SECRET] });
    const body = await subject.read({ known: sha(text) });
    expect(body).toEqual(await subject.read());
    expect([body.unchanged, body.version, body.readOnly]).toEqual([undefined, undefined, 'masked']);
  });

  test("only a person reading the working tree as text may ask: an agent, a head read and a base64 read get today's answers", async () => {
    const known = { known: sha(OLD) };
    expect((await mount(textFile(OLD), { agent: true }).read(known)).unchanged).toBeUndefined();
    expect((await mount(textFile(OLD)).read({ ...known, rev: 'head' })).unchanged).toBeUndefined();
    expect((await mount(textFile(OLD)).read({ ...known, format: 'base64' })).unchanged).toBeUndefined();
  });

  test('a read that is refused is refused as it is today, and a file that is not a version reads in full', async () => {
    const subject = mount(textFile(OLD));
    expect(await refusalOf(subject.readCall({ path: 'missing.txt', known: sha(OLD) }))).toEqual({
      code: 'not_found',
      status: 404,
    });
    expect(await refusalOf(subject.readCall({ known: 'ABC' }))).toEqual({ code: 'invalid_known', status: 400 });
    const binary = await mount({ type: 'file', bytes: new Uint8Array([0x61, 0, 0x62]) }).read({ known: sha(OLD) });
    expect([binary.unchanged, binary.readOnly]).toEqual([undefined, 'not-text']);
  });
});

describe('PUT fs/file', () => {
  test('saves the text and answers the version of what it wrote', async () => {
    const subject = mount(textFile(OLD));
    const response = await subject.save({ content: 'new\r\n', version: sha(OLD) });
    expect(response.status).toBe(200);
    expect(jsonOf(response)).toEqual({ version: sha('new\r\n') });
    expect(Buffer.from(subject.written[0] ?? []).toString()).toBe('new\r\n');
  });

  test('an agent is refused, and nothing is written', async () => {
    const subject = mount(textFile(OLD), { agent: true });
    expect(await refusalOf(subject.save({ content: 'x', version: sha(OLD) }))).toEqual({
      code: 'agent_not_allowed',
      status: 403,
    });
    expect(subject.written).toEqual([]);
  });

  test('a changed file is 409 with the text and version now on disk, and nothing is written', async () => {
    const subject = mount(textFile('theirs\n'));
    const error = (await subject.save({ content: 'mine', version: sha(OLD) }).catch((caught: unknown) => caught)) as {
      status: number;
      code: string;
      extra: unknown;
    };
    expect([error.status, error.code]).toEqual([409, 'changed']);
    expect(error.extra).toEqual({ current: { content: 'theirs\n', version: sha('theirs\n') } });
    expect(subject.written).toEqual([]);
  });

  test('a file that holds a vault value is 403 holds_secret, with no text and no version in the refusal', async () => {
    const subject = mount(textFile(`key=${SECRET}\n`), { secrets: [SECRET] });
    const error = (await subject.save({ content: 'x', version: sha('y') }).catch((caught: unknown) => caught)) as {
      status: number;
      code: string;
      extra: unknown;
      message: string;
    };
    expect([error.status, error.code, error.extra]).toEqual([403, 'holds_secret', undefined]);
    expect(error.message.includes(SECRET)).toBe(false);
    expect(subject.written).toEqual([]);
  });

  test('a password the read masks is refused to a save too, and no text or version comes back', async () => {
    // `à` ends a latin1 scan early: the read masks this file, so the save must refuse it (one verdict for both).
    const file = 'password=Voilà98765\n';
    const subject = mount(textFile(file));
    const read = await subject.read();
    expect([read.readOnly, read.version]).toEqual(['masked', undefined]);
    const error = (await subject
      .save({ content: 'x', version: '0'.repeat(64) })
      .catch((caught: unknown) => caught)) as {
      status: number;
      code: string;
      extra: unknown;
      message: string;
    };
    expect([error.status, error.code, error.extra]).toEqual([403, 'holds_secret', undefined]);
    expect(error.message.includes('Voilà')).toBe(false);
    expect(subject.written).toEqual([]);
  });

  test('a read-only query word or a version that is not a hash is refused before any work', async () => {
    const subject = mount(textFile(OLD));
    for (const query of [{ rev: 'head' }, { scope: 'media' }, { format: 'base64' }] as Record<string, string>[])
      expect(await refusalOf(subject.save({ content: 'x', version: sha(OLD) }, query))).toEqual({
        code: 'invalid_query',
        status: 400,
      });
    expect(await refusalOf(subject.save({ content: 'x', version: 'abc' }))).toEqual({
      code: 'invalid_request',
      status: 400,
    });
    expect(await refusalOf(subject.save({ content: 'x', version: sha(OLD), extra: 1 }))).toEqual({
      code: 'invalid_request',
      status: 400,
    });
  });

  test('the body is read to a bound that holds any file at the read limit, and the row is the one limit', () => {
    expect(SAVE_MAX_BYTES).toBe(MAX_FILE_BYTES);
    expect(FerretFileEndpoints.save.maxBytes).toBe(SAVE_MAX_BODY_BYTES);
    // JSON spells one byte as at most six (`\u0001`), plus the envelope.
    expect(SAVE_MAX_BODY_BYTES).toBeGreaterThanOrEqual(SAVE_MAX_BYTES * 6 + 100);
  });
});
