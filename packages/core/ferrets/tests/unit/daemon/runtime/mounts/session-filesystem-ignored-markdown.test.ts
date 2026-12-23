import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import {
  type FileBrowserDeps,
  sessionFilesystemRoutes,
} from '../../../../../daemon/lib/runtime/mounts/session-filesystem.ts';
import {
  AGENT_READ_FENCE,
  type SessionFileWriter,
  SessionFilesystem,
} from '../../../../../daemon/lib/session/filesystem/index.ts';
import { refusalOf } from '../../support/calls.ts';
import { jsonOf, requestOf } from '../../support/requests.ts';
import { FakeRootPinner, FakeSessionGit, type FakeNode, textFile, treeOf } from '../../session/filesystem/support.ts';

/**
 * A Markdown file Git ignores, through the real routes over a fake tree (docs/grants.md "A Markdown file git ignores may be read").
 * What the route adds to the domain's rule: the opt-in word `ignored=markdown`, who may use it, what leaves (masked text,
 * a version only to follow a change, the note), and that every other route keeps today's refusal. Values are synthetic.
 */
const READ = 'GET /v1/ferrets/:ferretId/fs/file';
const SAVE = 'PUT /v1/ferrets/:ferretId/fs/file';
const DIFF = 'GET /v1/ferrets/:ferretId/fs/diff';
const SECRET = 'fixture-credential-8842-longer';
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const TEXT = '# Notes\n\nprivate thoughts\n';
const NAME = 'docs/NOTES.md';

function mount(
  node: FakeNode,
  options: { agent?: boolean; secrets?: readonly string[]; ignored?: readonly string[] } = {},
) {
  const written: Uint8Array[] = [];
  const writer: SessionFileWriter = {
    replace: async (_rel, bytes) => {
      written.push(bytes);
    },
  };
  const ignored = options.ignored ?? [NAME];
  const filesystem = new SessionFilesystem(
    new FakeRootPinner({ tree: treeOf([NAME, node]) }),
    new FakeSessionGit({
      ignoreRule: () => '.gitignore:2: NOTES.md',
      ignoredPaths: (_cwd, rels) => new Set(rels.filter(rel => ignored.includes(rel))),
    }),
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
    readCall: (query: Record<string, string> = {}) => routes[READ](requestOf({ query: { path: NAME, ...query } })),
    read: async (query: Record<string, string> = {}) =>
      jsonOf<Record<string, unknown>>(await routes[READ](requestOf({ query: { path: NAME, ...query } }))),
    save: async (body: unknown) =>
      await routes[SAVE](requestOf({ method: 'PUT', params: { ferretId: 'f1' }, query: { path: NAME }, body })),
    diff: async () => await routes[DIFF](requestOf({ query: { path: NAME } })),
  };
}

describe('GET fs/file?ignored=markdown', () => {
  test('a person who asks is shown the text, the note that it is ignored, a version to follow by, and no way to edit', async () => {
    const body = await mount(textFile(TEXT)).read({ ignored: 'markdown' });
    expect(body.content).toBe(TEXT);
    expect([body.ignored, body.reason, body.readOnly, body.version]).toEqual([true, 'ignored', 'ignored', sha(TEXT)]);
  });

  test('without the word the file is refused as it is today, whoever asks', async () => {
    const body = await mount(textFile(TEXT)).read();
    expect([body.content, body.ignored, body.version, body.readOnly]).toEqual([undefined, true, undefined, undefined]);
  });

  test("an agent that asks gets today's refusal: nothing is gained by naming the word", async () => {
    const body = await mount(textFile(TEXT), { agent: true }).read({ ignored: 'markdown' });
    expect([body.content, body.ignored, body.version]).toEqual([undefined, true, undefined]);
  });

  test('the same word refuses a file inside an ignored folder', async () => {
    const inside = await mount(textFile(TEXT), { ignored: [NAME, 'docs'] }).read({ ignored: 'markdown' });
    expect([inside.content, inside.ignored]).toEqual([undefined, true]);
  });

  test('a file with a private value is shown MASKED, still with the note, and no hash of it leaves', async () => {
    const text = `# Keys\n\nkey=${SECRET}\n`;
    const body = await mount(textFile(text), { secrets: [SECRET] }).read({ ignored: 'markdown' });
    expect(JSON.stringify(body).includes(SECRET)).toBe(false);
    expect([body.ignored, body.redacted, body.readOnly, body.version]).toEqual([true, true, 'masked', undefined]);
    expect(String(body.content).includes('key=')).toBe(true);
  });

  test('following works: the version it holds answers { unchanged }, another answers the text', async () => {
    const subject = mount(textFile(TEXT));
    expect(await subject.read({ ignored: 'markdown', known: sha(TEXT) })).toEqual({
      unchanged: true,
      version: sha(TEXT),
    });
    expect((await subject.read({ ignored: 'markdown', known: sha('other') })).content).toBe(TEXT);
  });

  test('the word means nothing for a revision, a base64 read or the media folder, and any other value is refused', async () => {
    const subject = mount(textFile(TEXT));
    for (const query of [{ rev: 'head' }, { format: 'base64' }, { scope: 'media' }] as Record<string, string>[])
      expect(await refusalOf(subject.readCall({ ignored: 'markdown', ...query }))).toEqual({
        code: 'invalid_ignored',
        status: 400,
      });
    expect(await refusalOf(subject.readCall({ ignored: 'yes' }))).toEqual({ code: 'invalid_ignored', status: 400 });
  });

  test('an ordinary Markdown file asked the same way keeps its edit offer', async () => {
    const body = await mount(textFile(TEXT), { ignored: [] }).read({ ignored: 'markdown' });
    expect([body.content, body.ignored, body.readOnly, body.version]).toEqual([TEXT, undefined, undefined, sha(TEXT)]);
  });
});

describe('what stays closed for an ignored Markdown file', () => {
  test('it cannot be saved, and nothing is written', async () => {
    const subject = mount(textFile(TEXT));
    expect(await refusalOf(subject.save({ content: 'x', version: sha(TEXT) }))).toEqual({
      code: 'ignored',
      status: 403,
    });
    expect(subject.written).toEqual([]);
  });

  test('its diff is refused', async () => {
    expect(await refusalOf(mount(textFile(TEXT)).diff())).toEqual({ code: 'ignored', status: 403 });
  });
});
