/**
 * The stylesheet child sees `PATH` and nothing else (r12 H8, Opus review of H1). Durian's `scripts/build-css.ts` arrives from a git
 * dependency and runs as code in every Vite build; the build's environment (tokens, credentials) is not its business.
 * The real child that proves a canary never reaches it is `tests/integration/app/vite-durian-child-environment.test.ts`.
 */
import { describe, expect, it } from 'bun:test';
import { styleBuildEnvironment } from '../../../app/vite-durian.ts';

describe('the stylesheet build environment', () => {
  it('is PATH alone, however much the build was started with', () => {
    expect(
      styleBuildEnvironment({ PATH: '/bin', HOME: '/home/x', GITHUB_TOKEN: 't', NPM_TOKEN: 'n', FY_SECRET: 's' }),
    ).toEqual({ PATH: '/bin' });
  });

  it('is empty when the build has no PATH, never an undefined entry', () => {
    expect(styleBuildEnvironment({ HOME: '/home/x' })).toEqual({});
  });
});
