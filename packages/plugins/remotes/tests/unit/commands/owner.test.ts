import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkYes } from '../../../agent/commands/check.ts';
import { addYesKey, OwnersYes, reachesFile, removeYesKeys, yesKeys } from '../../../agent/commands/owner.ts';
import {
  isReachesLine,
  parseHello,
  REACHES_REFUSED,
  REMOTES_PROTOCOL,
  type SignedWords,
  type YesAllows,
  type YesKey,
  yesKeyText,
} from '../../../contract/index.ts';
import { ownerPasskey, type ProofChanges } from '../../support/owner-passkey.ts';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fyw-owner-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const SELF = { worker: 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA', name: 'office-box', user: 'deploy' };
const ASK = { ferret: 'mabc1234-0011aabb', minutes: 240, why: 'Read why the database is slow.' };
const PRESS = 'press00000000001';

async function worker(self = SELF, can: readonly YesAllows[] = ['run', 'terminal']) {
  const passkey = await ownerPasskey();
  const now = { ms: 1_000 };
  let keys: readonly YesKey[] = [passkey.key];
  let drawn = 0;
  const make = (who = self) =>
    new OwnersYes({
      self: who,
      keys: () => keys,
      can,
      check: checkYes,
      random: () => {
        drawn += 1;
        return `number${String(drawn).padStart(12, '0')}`;
      },
      forward: () => now.ms,
      ...reachesFile(root),
    });
  return { passkey, now, owner: make(), make, keep: (next: readonly YesKey[]) => (keys = next) };
}
type World = Awaited<ReturnType<typeof worker>>;

/** A press, with what was signed changed, and the verdict of the worker. */
async function pressed(
  { owner, passkey }: World,
  signed: Partial<Extract<SignedWords, { for: 'run' }>> = {},
  changes: ProofChanges = {},
  sent = ASK,
) {
  const own = await owner.number(PRESS);
  const proof = await passkey.sign({ for: 'run', worker: SELF.worker, ...own, ...ASK, ...signed }, changes);
  return await owner.run(PRESS, sent, proof);
}

describe('the owner’s yes at the worker', () => {
  test('holds when every word is the worker’s own, and only once', async () => {
    const world = await worker();
    const own = await world.owner.number(PRESS);
    const proof = await world.passkey.sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    expect(await world.owner.run(PRESS, ASK, proof)).toMatchObject({ ok: true, key: world.passkey.key });
    expect(await world.owner.run(PRESS, ASK, proof)).toMatchObject({ ok: false });
  });

  test.each([
    ['another worker', { worker: 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB' }],
    ['another name on the card', { name: 'test-box' }],
    ['another user', { user: 'nobody' }],
    ['another line of what it reaches', { reaches: 'nothing of weight' }],
    ['another number', { number: 'number999999999999' }],
    ['another ferret', { ferret: 'mabc1234-99999999' }],
    ['more minutes', { minutes: 60 }],
    ['another sentence of the ferret', { why: 'Only look at the clock.' }],
  ] as const)('a signature over %s is refused', async (_name, change) => {
    expect(await pressed(await worker(), change)).toMatchObject({ ok: false });
  });

  test.each([
    ['made as a new passkey and not as a yes', { type: 'webauthn.create' }],
    ['given on another page', { origin: 'https://evil.example' }],
    ['given inside another page', { crossOrigin: true }],
    ['touched but not checked', { flags: 0x01 }],
    ['not touched', { flags: 0x04 }],
    ['for another address', { rpId: 'evil.example' }],
  ] as const)('a yes that was %s is refused', async (_name, change) => {
    expect(await pressed(await worker(), {}, change)).toMatchObject({ ok: false });
  });

  test('a signature by a key the worker does not know is refused, and so is every yes once the key is taken away', async () => {
    const world = await worker();
    const stranger = await ownerPasskey();
    expect(await pressed({ ...world, passkey: stranger })).toMatchObject({ ok: false });
    expect(world.owner.stillKnown(world.passkey.key)).toBe(true);
    world.keep([]);
    expect(world.owner.stillKnown(world.passkey.key)).toBe(false);
    expect(await pressed(world)).toMatchObject({ ok: false });
  });

  test.each([
    ['all the card said, in its order', ['run', 'terminal'], ['run', 'terminal'], true],
    ['less than this worker can', ['run'], ['run'], true],
    ['more than was signed', ['run'], ['run', 'terminal'], false],
    ['less than was signed', ['run', 'terminal'], ['run'], false],
    ['no list, where one was signed', ['run', 'terminal'], undefined, false],
    ['the same in another order', ['terminal', 'run'], ['terminal', 'run'], false],
    ['a name twice', ['run', 'run'], ['run', 'run'], false],
    ['nothing', [], [], false],
    ['a name this worker does not know', ['run', 'sing'], ['run', 'sing'], false],
  ] as const)('what it allows is what was signed: %s', async (_case, signed, sent, holds) => {
    const { owner, passkey } = await worker();
    const own = await owner.number(PRESS);
    const proof = await passkey.sign({
      for: 'use',
      worker: SELF.worker,
      ...own,
      ...ASK,
      allows: signed as readonly YesAllows[],
    });
    const verdict = await owner.run(PRESS, sent === undefined ? ASK : { ...ASK, allows: sent }, proof);
    expect(verdict).toMatchObject(holds ? { ok: true, allows: sent } : { ok: false, sentence: expect.any(String) });
  });

  test('a list with something this worker was not started for is refused whole, and says so', async () => {
    const { owner, passkey } = await worker(SELF, ['run']);
    const allows = ['run', 'terminal'] as const;
    const proof = await passkey.sign({
      for: 'use',
      worker: SELF.worker,
      ...(await owner.number(PRESS)),
      ...ASK,
      allows,
    });
    expect(await owner.run(PRESS, { ...ASK, allows }, proof)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('was not started for'),
    });
  });

  test('a yes from before there was a list allows commands alone, and can not be sent as one with a list', async () => {
    const { owner, passkey } = await worker();
    const sign = async () =>
      await passkey.sign({ for: 'run', worker: SELF.worker, ...(await owner.number(PRESS)), ...ASK });
    expect(await owner.run(PRESS, ASK, await sign())).toMatchObject({ ok: true, allows: ['run'] });
    for (const allows of [['run'], ['run', 'terminal']] as const)
      expect(await owner.run(PRESS, { ...ASK, allows }, await sign())).toMatchObject({ ok: false });
  });

  test('what an unlock signs, 32 bytes of a daemon’s choosing, is no yes', async () => {
    const world = await worker();
    const own = await world.owner.number(PRESS);
    const words: SignedWords = { for: 'run', worker: SELF.worker, ...own, ...ASK };
    const { signedChallenge } = await import('../../../contract/index.ts');
    const hashAlone = (await signedChallenge(words)).slice(-32);
    expect(await world.owner.run(PRESS, ASK, await world.passkey.signChallenge(hashAlone))).toMatchObject({
      ok: false,
    });
  });

  test('five minutes after the press the number is gone, and more than a day is never allowed', async () => {
    const world = await worker();
    const own = await world.owner.number(PRESS);
    const proof = await world.passkey.sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    world.now.ms += 5 * 60_000;
    expect(await world.owner.run(PRESS, ASK, proof)).toMatchObject({ ok: false });
    const long = { ...ASK, minutes: 24 * 60 + 1 };
    expect(await pressed(world, long, {}, long)).toMatchObject({
      ok: false,
      sentence: 'A yes lasts at most 24 hours.',
    });
  });
});

describe('the line of what it reaches', () => {
  const write = async ({ owner, passkey }: World, next: string, press = PRESS) => {
    const own = await owner.number(press);
    return await owner.change(press, next, await passkey.sign({ for: 'reaches', worker: SELF.worker, ...own, next }));
  };

  test('is kept with its signature and said again after a restart', async () => {
    const world = await worker();
    expect(await world.owner.reaches()).toBe('');
    expect(await write(world, 'office network')).toEqual({ ok: true });
    expect(await world.make().reaches()).toBe('office network');
    expect(await write(world, 'office network, staging database')).toEqual({ ok: true });
    expect(await world.make().reaches()).toBe('office network, staging database');
    expect(statSync(join(root, 'reaches.json')).mode & 0o777).toBe(0o600);
  });

  test('a line written by hand, or moved to another computer, says nothing', async () => {
    const world = await worker();
    await write(world, 'office network');
    const path = join(root, 'reaches.json');
    const good = readFileSync(path, 'utf8');
    writeFileSync(path, good.replace('"reaches":"office network"', '"reaches":"nothing of weight"'));
    expect(await world.owner.reaches()).toBe('');
    writeFileSync(path, 'no json');
    expect(await world.owner.reaches()).toBe('');
    writeFileSync(path, good);
    expect(await world.owner.reaches()).toBe('office network');
    expect(await world.make({ ...SELF, name: 'test-box' }).reaches()).toBe('');
    expect(await world.make({ ...SELF, user: 'root' }).reaches()).toBe('');
    world.keep([]);
    expect(await world.owner.reaches()).toBe('');
  });

  // One shape for the page, this worker and its hello: a line the hello refuses would keep the worker out for ever.
  test.each([
    ['office network, staging database', true],
    ['caf\u00e9 \u{1F4BB} 日本', true],
    ['', true],
    ['x'.repeat(160), true],
    ['x'.repeat(161), false],
    ['office \u{1F469}\u200D\u{1F4BB} laptop', false],
    ['data\u00ADbase', false],
    ['two\nlines', false],
    ['half \uD83D', false],
  ])('%j: kept %p, and a hello says just what is kept', async (next, kept) => {
    const world = await worker();
    expect(await write(world, next)).toEqual(kept ? { ok: true } : { ok: false, sentence: REACHES_REFUSED });
    expect(isReachesLine(next)).toBe(kept);
    const says = (reaches: string) =>
      parseHello(
        JSON.stringify({
          t: 'hello',
          protocol: REMOTES_PROTOCOL,
          name: SELF.name,
          capabilities: ['browser', 'terminal'],
          commands: { user: SELF.user, reaches, can: ['run'] },
        }),
      ).ok;
    expect(says(next)).toBe(kept);
    expect(await world.make().reaches()).toBe(kept ? next : '');
    expect(says(await world.make().reaches())).toBe(true);
  });

  test('a yes to run is no change of the line', async () => {
    const { owner, passkey } = await worker();
    const own = await owner.number(PRESS);
    const proof = await passkey.sign({ for: 'run', worker: SELF.worker, ...own, ...ASK });
    expect(await owner.change(PRESS, 'everything', proof)).toMatchObject({ ok: false });
    expect(await owner.reaches()).toBe('');
  });
});

describe('the file of keys', () => {
  const uid = process.getuid?.();
  const places = () => ({ directory: join(root, 'own'), system: join(root, 'system'), uid });

  test('a key is added once, at most eight, and all are taken away together', async () => {
    const keys = await Promise.all(Array.from({ length: 9 }, async () => (await ownerPasskey()).key));
    const path = addYesKey(keys[0] as YesKey, places());
    addYesKey(keys[0] as YesKey, places());
    expect(path).toBe(join(root, 'own', 'yes-from'));
    expect(yesKeys(places())).toEqual([keys[0] as YesKey]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    for (const key of keys.slice(1, 8)) addYesKey(key, places());
    expect(() => addYesKey(keys[8] as YesKey, places())).toThrow('--remove');
    expect(removeYesKeys(places())).toBe(`Taken back: ${path} is gone, and what ran on such a yes ends now.`);
    expect(yesKeys(places())).toEqual([]);
    expect(removeYesKeys(places())).toBe('Nobody could say yes here.');
  });

  // Root is played by this test's own user, and the worker's user by another number.
  const asRoot = () => ({ ...places(), root: uid as number });
  const besideRoot = () => ({ ...asRoot(), uid: (uid as number) + 1 });

  test('root’s file counts alone, also when it is empty', async () => {
    const [left, owners] = [(await ownerPasskey()).key, (await ownerPasskey()).key];
    addYesKey(left, { ...places(), root: -1 });
    expect(yesKeys({ ...places(), root: -1 })).toEqual([left]);
    const path = addYesKey(owners, asRoot());
    expect(path).toBe(join(root, 'system', 'yes-from'));
    expect(statSync(path).mode & 0o777).toBe(0o644);
    expect(yesKeys(asRoot())).toEqual([owners]);
    const told = removeYesKeys(asRoot());
    expect(told).toContain("Nobody's yes counts on this computer now");
    expect(told).toContain(`sudo rm ${path}`);
    expect(yesKeys(asRoot())).toEqual([]);
    expect(readFileSync(join(root, 'own', 'yes-from'), 'utf8')).toContain(yesKeyText(left));
  });

  test('root closes it also where there was no file of root’s', async () => {
    addYesKey((await ownerPasskey()).key, { ...places(), root: -1 });
    removeYesKeys(asRoot());
    expect(yesKeys(asRoot())).toEqual([]);
  });

  test('beside root’s file, empty or not, no other user changes anything: told so, with the line to run', async () => {
    const { key, text } = await ownerPasskey();
    for (const make of [() => addYesKey(key, asRoot()), () => removeYesKeys(asRoot())]) {
      make();
      const before = readFileSync(join(root, 'system', 'yes-from'), 'utf8');
      expect(() => addYesKey(key, besideRoot())).toThrow(
        `Nothing was changed. Run it with sudo: sudo fyw yes-from ${text}`,
      );
      expect(() => removeYesKeys(besideRoot())).toThrow('sudo fyw yes-from --remove');
      expect(readFileSync(join(root, 'system', 'yes-from'), 'utf8')).toBe(before);
      expect(existsSync(join(root, 'own', 'yes-from'))).toBe(false);
    }
  });

  test('a file somebody else could have written is refused, not read', async () => {
    const path = addYesKey((await ownerPasskey()).key, places());
    chmodSync(path, 0o666);
    expect(() => yesKeys(places())).toThrow('somebody else');
    rmSync(path);
    mkdirSync(path);
    expect(() => yesKeys(places())).toThrow('somebody else');
  });

  test('a file in the system’s place that is not root’s is refused', async () => {
    if (uid === 0) return;
    mkdirSync(join(root, 'system'));
    writeFileSync(join(root, 'system', 'yes-from'), `${(await ownerPasskey()).text}\n`, { mode: 0o644 });
    expect(() => yesKeys(places())).toThrow('somebody else');
  });
});
