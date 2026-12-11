/**
 * A try build refuses to boot anywhere but a fy-try container, and an ordinary build never looks. Both are proved on REAL
 * compiles of the boot guard (`Bun.build` with the define), because the whole point of the switch is that it is a compile-time
 * fact: a runtime flag in a test would prove nothing about what a release binary does.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refuseTryBoot, tryBootRefusalFor } from '../../../host/try-boot.ts';

const scratch = mkdtempSync(join(tmpdir(), 'fy-try-boot-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const guardModule = join(import.meta.dir, '../../../host/try-boot.ts');

/** Compiles the guard with `define`, runs it with `env` and `port`, and returns what it answered. */
async function compiled(define: Record<string, string>, env: Record<string, string>, port: number) {
  const entry = join(scratch, `entry-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(
    entry,
    `import { refuseTryBoot } from ${JSON.stringify(guardModule)};
const said: string[] = [];
const exit = refuseTryBoot(process.env, ${port}, 'fyd', text => said.push(text));
console.log(JSON.stringify({ exit: exit ?? null, said }));
`,
  );
  const built = await Bun.build({ entrypoints: [entry], target: 'bun', define });
  expect(built.success).toBe(true);
  const out = `${entry}.js`;
  const [output] = built.outputs;
  if (output === undefined) throw new Error('the build made no output');
  writeFileSync(out, await output.text());
  const run = Bun.spawnSync(['bun', out], { env: { PATH: process.env.PATH ?? '', ...env } });
  expect(run.exitCode).toBe(0);
  return JSON.parse(run.stdout.toString()) as { exit: number | null; said: string[] };
}

const TRY = { __FY_TRY_INSTANCE__: 'true' };
const TRY_ORIGIN = { __FY_HOSTED_APP_ORIGIN__: '"https://try-pr-77.ferretry-try.pages.dev"' };

describe('an ordinary build (no define)', () => {
  test('never refuses, whatever its environment says', () => {
    expect(tryBootRefusalFor({}, 7457)).toBeUndefined();
    expect(tryBootRefusalFor({ FY_TRY_SLOT: '9' }, 80)).toBeUndefined();
    expect(refuseTryBoot({}, 7457, 'fyd', () => expect.unreachable())).toBeUndefined();
  });

  test('a real compile without the define boots with no slot, on the default port and the production origin', async () => {
    expect(await compiled({}, {}, 7457)).toEqual({ exit: null, said: [] });
  });
});

describe('a try build (the define compiled in)', () => {
  test('boots in a fy-try container: try origin, try port, slot 0 to 2', async () => {
    for (const [slot, port] of [
      ['0', 7600],
      ['1', 7601],
      ['2', 7602],
    ] as const) {
      expect(await compiled({ ...TRY, ...TRY_ORIGIN }, { FY_TRY_SLOT: slot }, port)).toEqual({ exit: null, said: [] });
    }
  });

  test('refuses on the production origin, with exit 78 and a sentence', async () => {
    const answer = await compiled(TRY, { FY_TRY_SLOT: '0' }, 7600);
    expect(answer.exit).toBe(78);
    expect(answer.said.join('')).toContain('https://ferretry.pages.dev');
    expect(answer.said.join('')).toContain('fyd: this is a TEST build');
  });

  test('refuses off a try port', async () => {
    const answer = await compiled({ ...TRY, ...TRY_ORIGIN }, { FY_TRY_SLOT: '0' }, 7457);
    expect(answer.exit).toBe(78);
    expect(answer.said.join('')).toContain('its port is 7457');
  });

  test('refuses with no FY_TRY_SLOT, and with one out of range', async () => {
    for (const env of [{}, { FY_TRY_SLOT: '3' }, { FY_TRY_SLOT: 'x' }] as Record<string, string>[]) {
      const answer = await compiled({ ...TRY, ...TRY_ORIGIN }, env, 7600);
      expect(answer.exit).toBe(78);
      expect(answer.said.join('')).toContain('FY_TRY_SLOT');
    }
  });
});

describe('the preview build (the define compiled in, on the preview origin)', () => {
  const PREVIEW = { ...TRY, __FY_HOSTED_APP_ORIGIN__: '"https://ferretry-v5.pages.dev"' };

  test('boots on port 7457 with FY_PREVIEW_INSTANCE=1', async () => {
    expect(await compiled(PREVIEW, { FY_PREVIEW_INSTANCE: '1' }, 7457)).toEqual({ exit: null, said: [] });
  });

  test('refuses without the unit marker, off 7457, or with a try slot instead of the marker', async () => {
    const noMarker = await compiled(PREVIEW, {}, 7457);
    expect(noMarker.exit).toBe(78);
    expect(noMarker.said.join('')).toContain('FY_PREVIEW_INSTANCE is not 1');
    const wrongPort = await compiled(PREVIEW, { FY_PREVIEW_INSTANCE: '1' }, 7458);
    expect(wrongPort.exit).toBe(78);
    expect(wrongPort.said.join('')).toContain('its port is 7458, not 7457');
    const slotOnly = await compiled(PREVIEW, { FY_TRY_SLOT: '0' }, 7600);
    expect(slotOnly.exit).toBe(78);
  });

  test('a build on the preview origin WITHOUT the define never looks (it is an ordinary build)', async () => {
    expect(await compiled({ __FY_HOSTED_APP_ORIGIN__: '"https://ferretry-v5.pages.dev"' }, {}, 7000)).toEqual({
      exit: null,
      said: [],
    });
  });
});
