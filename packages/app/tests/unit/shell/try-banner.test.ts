import { describe, expect, test } from 'bun:test';
import { thisBuildTryBanner, tryBanner } from '../../../src/shell/try-banner.ts';

const TRY_ORIGIN = 'https://try-pr-3100.ferretry-try.pages.dev';

describe('the red test-instance banner rule', () => {
  test('an ordinary app connected to an ordinary daemon draws nothing', () => {
    expect(
      tryBanner({ appIsTry: false, appOrigin: 'https://ferretry.pages.dev', daemonPullRequest: undefined }),
    ).toBeUndefined();
    expect(thisBuildTryBanner(undefined)).toBeUndefined();
  });

  test('this test build is not a try app, so the daemon alone decides', () => {
    expect(thisBuildTryBanner(77)?.text).toBe('TEST INSTANCE · PR 77');
  });

  test('a try app draws it, naming the PR of its own origin, with or without a daemon', () => {
    expect(tryBanner({ appIsTry: true, appOrigin: TRY_ORIGIN, daemonPullRequest: undefined })?.text).toBe(
      'TEST INSTANCE · PR 3100',
    );
    expect(tryBanner({ appIsTry: true, appOrigin: TRY_ORIGIN, daemonPullRequest: 9 })?.pullRequest).toBe(3100);
  });

  test('an ordinary app connected to a daemon that says it is a try build draws it for that PR', () => {
    expect(tryBanner({ appIsTry: false, appOrigin: 'https://ferretry.pages.dev', daemonPullRequest: 41 })?.text).toBe(
      'TEST INSTANCE · PR 41',
    );
  });

  test('a build that says it is a try app on an origin that is not a try origin draws nothing', () => {
    expect(
      tryBanner({ appIsTry: true, appOrigin: 'https://ferretry.pages.dev', daemonPullRequest: undefined }),
    ).toBeUndefined();
  });
});
