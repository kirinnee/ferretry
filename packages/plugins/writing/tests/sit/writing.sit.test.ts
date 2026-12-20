/**
 * `<binary> writing …` through the real composition root, as a separate process: print, set from a file and from
 * stdin, reset, and the exit code on a refusal and on a held save.
 *
 * Like every CLI journey in this tier it drives the shipped wiring (the generated registry, `readText` from the real
 * shell, the exit codes) against a small daemon double, so what it proves is what the CLI SENDS and SAYS. That the REAL
 * daemon keeps the comments, holds a loosening and tells the running ferrets is the unit and integration tiers' proof
 * (`tests/unit/daemon.test.ts`, `tests/integration/config-on-disk.test.ts`), which a double cannot give.
 *
 * SIT TIER: it spawns the CLI (`CLI_BIN`, else the bun entry), so it needs the built CLI and the generated registry.
 */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { DEFAULT_WRITING_PROMPT, type WritingDocument } from '../../contract/index.ts';
import { binaryName, bootstrapAnswer, type CliDriver, type CliResult, sitDriver, sitEnvironment } from './support.ts';

const ADMIN_TOKEN = 'sit-admin-token';

/** `GET`/`PUT /v1/writing` the way the daemon answers: one etag per version, a 409 for a stale one, a 400 for a refusal. */
class FakeWritingDaemon {
  text = '';
  held: string[] = [];
  /** A hand edit lands right after the next read: the etag that read gave is stale by the time the CLI writes. */
  moveAfterRead = false;
  #version = 1;
  readonly puts: { text: string; etag: string; bearer: string }[] = [];
  readonly #server: ReturnType<typeof Bun.serve>;

  constructor() {
    this.#server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: request => this.#handle(request) });
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.#server.port}`;
  }

  stop(): void {
    this.#server.stop(true);
  }

  #document(): WritingDocument {
    return {
      text: this.text === '' ? DEFAULT_WRITING_PROMPT : this.text,
      isDefault: this.text === '',
      etag: `v${this.#version}`,
      problems: [],
      held: this.held,
    };
  }

  async #handle(request: Request): Promise<Response> {
    const bootstrap = bootstrapAnswer(request);
    if (bootstrap !== undefined) return bootstrap;
    const path = new URL(request.url).pathname;
    if (path !== '/v1/writing') return Response.json({ error: `unknown route ${path}` }, { status: 404 });
    if (request.method === 'GET') {
      const answer = Response.json(this.#document());
      if (this.moveAfterRead) this.#version += 1;
      return answer;
    }
    const body = (await request.json()) as { text: string; etag: string };
    this.puts.push({ ...body, bearer: request.headers.get('authorization')?.replace(/^Bearer /u, '') ?? '' });
    if (body.etag !== `v${this.#version}`)
      return Response.json(
        { error: 'writing.yaml changed while you were editing it; read it again', code: 'writing_conflict' },
        { status: 409 },
      );
    if (body.text.includes('sk-ant-'))
      return Response.json(
        { error: 'writing.yaml was not changed: a raw secret', code: 'invalid_request' },
        { status: 400 },
      );
    // A reference to a secret is a loosening: written to the file, held, the old prompt stays in effect.
    if (body.text.includes('${secret:')) {
      this.held = ['adds a secret reference'];
      this.#version += 1;
      return Response.json({ ...this.#document(), inEffect: false });
    }
    this.text = body.text.trim() === '' ? '' : body.text;
    this.#version += 1;
    return Response.json({ ...this.#document(), inEffect: true });
  }
}

let driver: CliDriver;
let daemon: FakeWritingDaemon;
let folder: string;

const cli = (args: string[], stdin?: string): Promise<CliResult> =>
  driver.run(args, sitEnvironment({ FY_URL: daemon.baseUrl, FY_TOKEN: ADMIN_TOKEN }), stdin);

const file = (name: string, text: string): string => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};

beforeAll(() => {
  driver = sitDriver();
  daemon = new FakeWritingDaemon();
  folder = mkdtempSync(join(tmpdir(), 'fy-writing-sit-files-'));
});

afterAll(() => {
  daemon.stop();
  rmSync(folder, { recursive: true, force: true });
});

describe(`${binaryName} writing (SIT, ${process.env.CLI_BIN ? 'compiled binary' : 'bun entry'})`, () => {
  it('prints the built-in prompt in effect', async () => {
    const actual = await cli(['writing']);
    should(actual.code).equal(0, actual.err);
    should(actual.out).containEql('Durian Markdown').and.containEql('2 to 6 words');
  });

  it('prints the document as JSON with --json', async () => {
    const actual = await cli(['writing', '--json']);
    should(actual.code).equal(0, actual.err);
    should(JSON.parse(actual.out)).containEql({ isDefault: true, etag: 'v1' });
  });

  it('sets the prompt from a file, with the host credential and the etag it read', async () => {
    const actual = await cli(['writing', 'set', file('mine.md', 'Titles: two words.\n')]);
    should(actual.code).equal(0, actual.err);
    should(actual.out).containEql('saved').and.containEql('Running ferrets were told');
    should(daemon.puts.at(-1)).eql({ text: 'Titles: two words.\n', etag: 'v1', bearer: ADMIN_TOKEN });
    should((await cli(['writing'])).out).containEql('Titles: two words.');
  });

  it('sets the prompt from stdin with -', async () => {
    const actual = await cli(['writing', 'set', '-'], 'Answer first.\n');
    should(actual.code).equal(0, actual.err);
    should(daemon.puts.at(-1)?.text).equal('Answer first.\n');
    should((await cli(['writing'])).out).containEql('Answer first.');
  });

  it('resets to the built-in prompt', async () => {
    const actual = await cli(['writing', 'reset']);
    should(actual.code).equal(0, actual.err);
    should(actual.out).containEql('built-in');
    should(daemon.puts.at(-1)?.text).equal('');
    should((await cli(['writing'])).out).containEql('Durian Markdown');
  });

  it('exits 1 with the sentence when the daemon refuses a save', async () => {
    const actual = await cli(['writing', 'set', file('secret.md', 'use sk-ant-api03-AAAA')]);
    should(actual.code).equal(1);
    should(actual.err).containEql('a raw secret');
  });

  it('exits 1 with the sentence when the file moved under the save', async () => {
    // The daemon moves between the CLI's read and its write: the etag it names is stale.
    daemon.moveAfterRead = true;
    try {
      const actual = await cli(['writing', 'set', file('late.md', 'late')]);
      should(actual.code).equal(1);
      should(actual.err).containEql('changed while you were editing');
      should(daemon.text).not.equal('late');
    } finally {
      daemon.moveAfterRead = false;
    }
  });

  it('exits 1 when no file is named, and when the file is not there', async () => {
    const none = await cli(['writing', 'set']);
    should(none.code).not.equal(0);
    const missing = await cli(['writing', 'set', join(folder, 'absent.md')]);
    should(missing.code).equal(1);
  });

  it('says a held save is HELD, not saved, and names what waits', async () => {
    const actual = await cli(['writing', 'set', file('held.md', 'Use ${secret:REVIEW} here.')]);
    should(actual.code).equal(0, actual.err);
    should(actual.out).containEql('HELD').and.not.containEql('saved');
    should(actual.err).containEql('HELD').and.containEql('adds a secret reference');
  });
});
