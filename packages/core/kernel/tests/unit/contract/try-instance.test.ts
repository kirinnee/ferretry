import { describe, expect, test } from 'bun:test';
import {
  PREVIEW_ORIGIN,
  PREVIEW_PORT,
  TRY_INSTANCE,
  TRY_PORTS,
  tryBootRefusal,
  tryInstanceBuild,
  tryInstancePullRequest,
  tryPullRequest,
  testInstanceKind,
} from '../../../contract/try-instance.ts';

const TRY_ORIGIN = 'https://try-pr-3100.ferretry-try.pages.dev';

describe('the try-build fact', () => {
  test('this test run (no define) is not a try build', () => {
    expect(TRY_INSTANCE).toBe(false);
  });

  test('only the compiled value true is a try build; a string, a number or nothing is not', () => {
    expect(tryInstanceBuild(true)).toBe(true);
    for (const other of [undefined, false, 'true', '1', 1, null, {}]) expect(tryInstanceBuild(other)).toBe(false);
  });

  test('a try origin names its pull request; no other origin does', () => {
    expect(tryPullRequest(TRY_ORIGIN)).toBe(3100);
    for (const other of [
      'https://ferretry.pages.dev',
      'https://ferretry-v5.pages.dev',
      'https://try-pr-0.ferretry-try.pages.dev',
      'https://try-pr-012.ferretry-try.pages.dev',
      'https://try-pr-1.ferretry-try.pages.dev.evil.example',
      'http://try-pr-1.ferretry-try.pages.dev',
      'https://try-pr-1.ferretry-try.pages.dev/',
      'https://xtry-pr-1.ferretry-try.pages.dev',
    ]) {
      expect(tryPullRequest(other)).toBeUndefined();
    }
  });

  test('only a try BUILD reports a pull request', () => {
    expect(tryInstancePullRequest(true, TRY_ORIGIN)).toBe(3100);
    expect(tryInstancePullRequest(false, TRY_ORIGIN)).toBeUndefined();
    expect(tryInstancePullRequest(true, 'https://ferretry.pages.dev')).toBeUndefined();
  });
});

describe('the boot guard of a try build', () => {
  const good = { origin: TRY_ORIGIN, port: 7601, slot: '1', preview: undefined } as const;

  test('a try origin, a try port and a fy-try slot start', () => {
    for (const [index, port] of TRY_PORTS.entries()) {
      expect(tryBootRefusal({ ...good, port, slot: String(index) })).toBeUndefined();
    }
  });

  test('a production or any other origin refuses, says which origin, and names both shapes that may boot', () => {
    for (const origin of [
      'https://ferretry.pages.dev',
      'https://ferretry-v5.pages.dev.evil.example',
      'http://ferretry-v5.pages.dev',
    ]) {
      const sentence = tryBootRefusal({ ...good, origin });
      expect(sentence).toContain(origin);
      expect(sentence).toContain('refuses to start');
      expect(sentence).toContain('try-pr-<n>.ferretry-try.pages.dev');
      expect(sentence).toContain(PREVIEW_ORIGIN);
    }
  });

  test('a port outside 7600 to 7602 refuses', () => {
    for (const port of [7457, 7599, 7603, 0])
      expect(tryBootRefusal({ ...good, port })).toContain(`its port is ${port}`);
  });

  test('a missing or out-of-range slot refuses: it is not a fy-try container', () => {
    for (const slot of [undefined, '', '3', '-1', '01', 'a', '1 ']) {
      expect(tryBootRefusal({ ...good, slot })).toContain('FY_TRY_SLOT');
    }
  });

  test('every broken fact is named at once', () => {
    const sentence = tryBootRefusal({ ...good, origin: 'https://ferretry.pages.dev', port: 80, slot: undefined }) ?? '';
    expect(sentence).toContain('hosted app origin');
    expect(sentence).not.toContain('its port is 80');
    const broken = tryBootRefusal({ ...good, port: 80, slot: undefined }) ?? '';
    expect(broken).toContain('its port is 80');
    expect(broken).toContain('FY_TRY_SLOT');
  });
});

describe('the boot guard of the 5.0 preview build', () => {
  const preview = { origin: PREVIEW_ORIGIN, port: PREVIEW_PORT, slot: undefined, preview: '1' } as const;

  test('exactly the preview origin, port 7457 and FY_PREVIEW_INSTANCE=1 start', () => {
    expect(tryBootRefusal(preview)).toBeUndefined();
  });

  test('every wrong field refuses with its own sentence', () => {
    expect(tryBootRefusal({ ...preview, port: 7458 })).toContain('its port is 7458, not 7457');
    for (const marker of [undefined, '', '0', 'true', '2', ' 1'])
      expect(tryBootRefusal({ ...preview, preview: marker })).toContain('FY_PREVIEW_INSTANCE is not 1');
    const all = tryBootRefusal({ ...preview, port: 80, preview: undefined }) ?? '';
    expect(all).toContain('PREVIEW build');
    expect(all).toContain('its port is 80');
    expect(all).toContain('FY_PREVIEW_INSTANCE');
  });

  test('a try slot or try port does not make a preview origin boot, and the marker does not make a try origin boot', () => {
    expect(tryBootRefusal({ origin: PREVIEW_ORIGIN, port: 7600, slot: '0', preview: undefined })).toContain(
      'FY_PREVIEW_INSTANCE',
    );
    expect(tryBootRefusal({ origin: TRY_ORIGIN, port: PREVIEW_PORT, slot: undefined, preview: '1' })).toContain(
      'FY_TRY_SLOT',
    );
  });
});

describe('the one origin check', () => {
  test('names the two test-build kinds and nothing else', () => {
    expect(testInstanceKind(TRY_ORIGIN)).toBe('try');
    expect(testInstanceKind(PREVIEW_ORIGIN)).toBe('preview');
    for (const other of [
      'https://ferretry.pages.dev',
      'https://ferretry-v5.pages.dev/',
      'https://ferretry-v5.pages.dev:443',
      'http://ferretry-v5.pages.dev',
      'https://xferretry-v5.pages.dev',
      'https://ferretry-v5.pages.dev.evil.example',
      '',
    ])
      expect(testInstanceKind(other)).toBeUndefined();
  });

  test('the preview origin names no pull request, so a daemon on it reports no try instance', () => {
    expect(tryPullRequest(PREVIEW_ORIGIN)).toBeUndefined();
    expect(tryInstancePullRequest(true, PREVIEW_ORIGIN)).toBeUndefined();
  });
});
