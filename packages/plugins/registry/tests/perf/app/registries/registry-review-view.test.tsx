import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { callProblems, P90_CALLS } from '@ferretry/std/testing/gaps';
import { ReviewBody } from '../../../../app/features/registries/registry-review-view.tsx';

// The speed half of `tests/unit/app/registries/registry-review-view.test.tsx`: a 2 MiB file of zero-width spaces mounts
// closed, within a bound. The unit file proves what is on screen without a clock. Judged as a p90 of 11 mounts, each a
// fresh view (the unmount is outside the clock).
describe('large files and long runs', () => {
  const ZWSP = String.fromCodePoint(0x200b);
  const BUDGET_MS = 3000;

  it('shows a 2 MiB file of zero-width spaces closed within 3 s', async () => {
    const text = ZWSP.repeat(2 * 1024 * 1024);
    const durations: number[] = [];
    for (let call = 0; call < P90_CALLS; call += 1) {
      const started = performance.now();
      const view = await mount(<ReviewBody entries={[{ label: 'Skill file SKILL.md', text, document: true }]} />);
      durations.push(performance.now() - started);
      await view.unmount();
    }
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });
});
