import { describe, it } from 'bun:test';
import should from 'should';
import { ferretMemoryView } from '../../../../daemon/lib/cgroups/memory-view.ts';

const kept = { at: '2026-12-22T18:00:00.000Z', fleetSlowed: false, rows: [], stopped: [] };
const linux = {
  enabled: true,
  platform: 'linux',
  unifiedHierarchy: true,
  kept,
  watchedMs: 5_000,
  nowMs: Date.parse(kept.at) + 30_000,
};

describe('when the memory of each ferret is known', () => {
  it('should be known only on Linux with cgroup v2, limits on and one look made', () => {
    should(ferretMemoryView(linux)).deepEqual({ known: true, ...kept });
  });

  it('should call a look older than two minutes "no look", never the page of that moment', () => {
    should(ferretMemoryView({ ...linux, nowMs: Date.parse(kept.at) + 120_000 })).containEql({ known: true });
    should(ferretMemoryView({ ...linux, nowMs: Date.parse(kept.at) + 120_001 })).deepEqual({
      known: false,
      why: 'no-look',
      lastLookAt: kept.at,
    });
  });

  it('should say why it is not known, in the order of what is wrong', () => {
    should(ferretMemoryView({ ...linux, enabled: false, platform: 'darwin' })).deepEqual({
      known: false,
      why: 'limits-off',
    });
    should(ferretMemoryView({ ...linux, platform: 'darwin' })).deepEqual({ known: false, why: 'macos' });
    should(ferretMemoryView({ ...linux, unifiedHierarchy: false })).deepEqual({ known: false, why: 'no-cgroups' });
    should(ferretMemoryView({ ...linux, platform: 'freebsd' })).deepEqual({ known: false, why: 'no-cgroups' });
    should(ferretMemoryView({ ...linux, kept: undefined })).deepEqual({ known: false, why: 'not-yet' });
    // A first look is awaited for a minute; with none after that, "no look" is the answer, not "soon".
    should(ferretMemoryView({ ...linux, kept: undefined, watchedMs: 61_000 })).deepEqual({
      known: false,
      why: 'no-look',
    });
  });
});
