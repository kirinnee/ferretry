import { describe, expect, test } from 'bun:test';
import { PREVIEW_BANNER_TEXT, tryBanner } from '../../../src/shell/try-banner.ts';

describe('the red test-instance banner rule (a fact of the machine on screen, never of the app build)', () => {
  test('an ordinary daemon draws nothing', () => {
    expect(tryBanner({ kind: undefined, pullRequest: undefined })).toBeUndefined();
  });

  test('a try daemon names its pull request', () => {
    expect(tryBanner({ kind: 'try', pullRequest: 41 })?.text).toBe('TEST INSTANCE · PR 41');
    expect(tryBanner({ kind: 'try', pullRequest: 41 })?.pullRequest).toBe(41);
  });

  test('a daemon from before the field that still names a pull request draws the same banner', () => {
    expect(tryBanner({ kind: undefined, pullRequest: 41 })?.text).toBe('TEST INSTANCE · PR 41');
  });

  test('the preview daemon says it is the preview with no passkey', () => {
    const banner = tryBanner({ kind: 'preview', pullRequest: undefined });
    expect(banner?.text).toBe('TEST INSTANCE · PREVIEW · no passkey');
    expect(banner?.text).toBe(PREVIEW_BANNER_TEXT);
    expect(banner?.pullRequest).toBeUndefined();
  });

  test('a try daemon with no pull request still says it is a test instance', () => {
    expect(tryBanner({ kind: 'try', pullRequest: undefined })?.text).toBe('TEST INSTANCE');
  });
});
