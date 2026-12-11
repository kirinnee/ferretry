import { describe, expect, test } from 'bun:test';
import {
  TRY_INSTANCE,
  TRY_PORTS,
  tryBootRefusal,
  tryInstanceBuild,
  tryInstancePullRequest,
  tryPullRequest,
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
  const good = { origin: TRY_ORIGIN, port: 7601, slot: '1' } as const;

  test('a try origin, a try port and a fy-try slot start', () => {
    for (const [index, port] of TRY_PORTS.entries()) {
      expect(tryBootRefusal({ ...good, port, slot: String(index) })).toBeUndefined();
    }
  });

  test('a production or preview origin refuses, and says which origin', () => {
    for (const origin of ['https://ferretry.pages.dev', 'https://ferretry-v5.pages.dev']) {
      const sentence = tryBootRefusal({ ...good, origin });
      expect(sentence).toContain(origin);
      expect(sentence).toContain('refuses to start');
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
    const sentence = tryBootRefusal({ origin: 'https://ferretry.pages.dev', port: 80, slot: undefined }) ?? '';
    expect(sentence).toContain('hosted app origin');
    expect(sentence).toContain('its port is 80');
    expect(sentence).toContain('FY_TRY_SLOT');
  });
});
