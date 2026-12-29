/**
 * `FerretsApi.launchDrift`: a lead's own mode, as its harness says it launched, in four closed words. Only a changed `permission-mode`
 * section is `mode`; another section is `other`; nothing the harness can say (or a ferret nobody holds) is `unknown`.
 */
import { expect, test } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

test('a ferret on the settings it would be launched with is current', async () => {
  const f = additivesFixture();
  f.harness.launchAnswers.set(f.id, { kind: 'current' });
  expect(await f.service.launchDrift(f.id)).toBe('current');
  expect(f.harness.launchAsked).toEqual([f.id]);
});

test('only a changed permission mode is "mode"; any other changed section is "other"', async () => {
  const f = additivesFixture();
  f.harness.launchAnswers.set(f.id, { kind: 'drifted', sections: ['fixed-layer', 'permission-mode'] });
  expect(await f.service.launchDrift(f.id)).toBe('mode');
  f.harness.launchAnswers.set(f.id, { kind: 'drifted', sections: ['fixed-layer'] });
  expect(await f.service.launchDrift(f.id)).toBe('other');
});

test('a harness that cannot say, throws, or has no comparison is unknown, and so is a ferret nobody holds', async () => {
  const f = additivesFixture();
  f.harness.launchAnswers.set(f.id, { kind: 'unknown' });
  expect(await f.service.launchDrift(f.id)).toBe('unknown');
  f.harness.launchAnswers.set(f.id, new Error('harness gone'));
  expect(await f.service.launchDrift(f.id)).toBe('unknown');
  expect(await f.service.launchDrift('fy-nobody-holds-this' as FerretId)).toBe('unknown');
  (f.harness as { launchSettings?: unknown }).launchSettings = undefined;
  expect(await f.service.launchDrift(f.id)).toBe('unknown');
});
