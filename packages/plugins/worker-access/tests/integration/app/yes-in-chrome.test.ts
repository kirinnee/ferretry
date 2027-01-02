import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { readYesKey, signedChallenge, type SignedWords, type YesProof } from '@ferretry/plugin-remotes/contract';
import { checkYes, OwnersYes } from '@ferretry/plugin-remotes/commands-worker';
import type { Page } from 'playwright-core';

/**
 * THE OWNER'S YES, END TO END BUT FOR THE LINK: the page's own code makes the passkey and signs in a real Chrome (its made-up authenticator stands
 * for the phone's), and the worker's own code judges the answer. Nothing between them is made up.
 */
setDefaultTimeout(60_000);

let server: ReturnType<typeof Bun.serve> | undefined;
let directory = '';
let page: Page;
let close = async (): Promise<void> => undefined;
let onlyTheNext = async (): Promise<void> => undefined;

interface InPage {
  make(): Promise<{ text: string; mark: string }>;
  sign(words: SignedWords): Promise<YesProof>;
  forget(): void;
  known(): string | undefined;
  unlock(challenge: string): Promise<{ ok: true; answer: YesProof } | { ok: false; said: string }>;
}
declare global {
  // eslint-disable-next-line no-var
  var yes: InPage;
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'yes-in-chrome-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/yes-page.ts'], {
    cwd: import.meta.dir,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the page did not build (${code}):\n${stderr}\n${stdout}`);
  const js = await readFile((JSON.parse(stdout.trim().split('\n').at(-1) as string) as { js: string }).js, 'utf8');
  server = Bun.serve({
    hostname: 'localhost',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response('<!doctype html><title>yes</title><script type="module" src="/app.js"></script>', {
            headers: { 'content-type': 'text/html' },
          }),
  });
  const context = await (await sharedChromium()).newContext();
  page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto(`http://localhost:${server.port}/`);
  await page.waitForFunction(() => 'yes' in globalThis);
  onlyTheNext = async () => void (await cdp.send('WebAuthn.clearCredentials', { authenticatorId }));
  close = async () => await context.close();
}, 180_000);

afterAll(async () => {
  await close();
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const SELF = { worker: 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA', name: 'office-box', user: 'deploy' };
const ASK = { ferret: 'mabc1234-0011aabb', minutes: 240, why: 'Read why the “staging” database is slow.' };

/** A worker that knows the page's key: the worker's own class over the worker's own check, with a clock the test moves. */
async function worker(text: string) {
  const key = readYesKey(text);
  if (key === undefined) throw new Error('the worker could not read the page’s key');
  const now = { ms: 1_000 };
  let kept: string | undefined;
  let drawn = 0;
  const owner = new OwnersYes({
    self: SELF,
    keys: () => [key],
    can: ['run', 'terminal'],
    check: checkYes,
    random: () => {
      drawn += 1;
      return `number${String(drawn).padStart(10, '0')}`;
    },
    forward: () => now.ms,
    readReaches: () => kept,
    writeReaches: written => {
      kept = written;
    },
  });
  return { owner, now, key, edit: (change: (was: string) => string) => (kept = change(kept ?? '')) };
}
const sign = async (words: SignedWords): Promise<YesProof> =>
  await page.evaluate(async said => await globalThis.yes.sign(said), words);

describe('the owner’s yes: made and signed by the page, judged by the worker', () => {
  test('a yes over what the worker says of itself is taken, once', async () => {
    const made = await page.evaluate(async () => await globalThis.yes.make());
    expect(made.mark).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/u);
    const { owner } = await worker(made.text);
    const own = await owner.number('press-one-0000000');
    expect(own).toMatchObject({ name: 'office-box', user: 'deploy', reaches: '' });
    const proof = await sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    expect(await owner.run('press-one-0000000', ASK, proof)).toMatchObject({ ok: true });
    // The same answer again: its number is struck out.
    expect(await owner.run('press-one-0000000', ASK, proof)).toMatchObject({ ok: false });
  });

  test('a phone that does not know the passkey’s id is offered it by the browser', async () => {
    // With several for one address a person picks; nobody picks here, so there is one.
    await onlyTheNext();
    const made = await page.evaluate(async () => await globalThis.yes.make());
    await page.evaluate(() => globalThis.yes.forget());
    const { owner } = await worker(made.text);
    const own = await owner.number('press-two-0000000');
    const proof = await sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    expect(await owner.run('press-two-0000000', ASK, proof)).toMatchObject({ ok: true });
    expect(await page.evaluate(() => globalThis.yes.known())).toBeUndefined();
  });

  test('the passkey’s id stands in nothing that is sent', async () => {
    const made = await page.evaluate(async () => await globalThis.yes.make());
    const id = (await page.evaluate(() => globalThis.yes.known())) ?? '';
    expect(id.length).toBeGreaterThan(10);
    const { owner } = await worker(made.text);
    const own = await owner.number('press-six-0000000');
    const proof = await sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    expect(made.text + JSON.stringify(proof)).not.toContain(id);
    expect(Buffer.from(proof.authenticatorData, 'base64url').includes(Buffer.from(id, 'base64url'))).toBe(false);
  });

  const other = <T extends object>(change: T) => change;
  test.each([
    ['another worker that calls itself the same', other({ worker: 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB' })],
    ['another number', other({ number: 'number9999999999' })],
    ['another name on the card', other({ name: 'test-box' })],
    ['another user', other({ user: 'root' })],
    ['other words about what it reaches', other({ reaches: 'nothing of value' })],
    ['another ferret', other({ ferret: 'mxyz9999-ffffffff' })],
    ['more minutes', other({ minutes: 1_440 })],
    ['another why', other({ why: 'Something harmless.' })],
  ])('a yes signed over %s is refused', async (_what, change) => {
    const made = await page.evaluate(async () => await globalThis.yes.make());
    const { owner } = await worker(made.text);
    const own = await owner.number('press-three-00000');
    const proof = await sign({ for: 'run', worker: SELF.worker, ...own, ...ASK, ...change });
    expect(await owner.run('press-three-00000', ASK, proof)).toMatchObject({ ok: false });
  });

  test('a key the worker does not know, a number five minutes old and more than a day are refused', async () => {
    const first = await page.evaluate(async () => await globalThis.yes.make());
    const { owner, now } = await worker(first.text);
    const late = await owner.number('press-late-000000');
    const inTime = await sign({ for: 'run', worker: SELF.worker, ...late, ...ASK });
    now.ms += 5 * 60_000;
    expect(await owner.run('press-late-000000', ASK, inTime)).toMatchObject({ ok: false });
    const long = { ...ASK, minutes: 1_441 };
    const day = await owner.number('press-long-000000');
    const tooLong = await sign({ for: 'run', worker: SELF.worker, ...day, ...long });
    expect(await owner.run('press-long-000000', long, tooLong)).toEqual({
      ok: false,
      sentence: 'A yes lasts at most 24 hours.',
    });
    await page.evaluate(async () => await globalThis.yes.make());
    const own = await owner.number('press-other-00000');
    const proof = await sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    expect(await owner.run('press-other-00000', ASK, proof)).toMatchObject({ ok: false });
  });

  test('the ordinary unlock signs none of it, whatever a daemon sends', async () => {
    const made = await page.evaluate(async () => await globalThis.yes.make());
    const { owner, key } = await worker(made.text);
    const own = await owner.number('press-unlock-0000');
    const words: SignedWords = { for: 'run', worker: SELF.worker, ...own, ...ASK };
    const wanted = await signedChallenge(words);
    const asUnlock = await page.evaluate(
      async challenge => await globalThis.yes.unlock(challenge),
      Buffer.from(wanted).toString('base64url'),
    );
    expect(asUnlock).toMatchObject({ ok: false });
    // And a true signature over 32 bytes, the hash alone, is none the worker takes.
    const hash = await page.evaluate(
      async challenge => await globalThis.yes.unlock(challenge),
      Buffer.from(wanted.subarray(-32)).toString('base64url'),
    );
    if (!hash.ok) throw new Error(`the ordinary unlock should sign 32 bytes: ${hash.said}`);
    expect(await checkYes(key, hash.answer, wanted.subarray(-32))).toBe(true);
    expect(await owner.run('press-unlock-0000', ASK, hash.answer)).toMatchObject({ ok: false });
  });

  test('the line of what it reaches is kept with its signature; a line changed by hand is not said', async () => {
    const made = await page.evaluate(async () => await globalThis.yes.make());
    const { owner, edit } = await worker(made.text);
    const own = await owner.number('press-words-00000');
    const next = 'office network, staging database';
    const proof = await sign({ for: 'reaches', worker: SELF.worker, ...own, next });
    // A yes for the line of words allows no commands.
    expect(await owner.change('press-words-00000', next, proof)).toEqual({ ok: true });
    expect(await owner.reaches()).toBe(next);
    edit(was => was.replace('office network', 'harmless test box'));
    expect(await owner.reaches()).toBe('');
  });
});
