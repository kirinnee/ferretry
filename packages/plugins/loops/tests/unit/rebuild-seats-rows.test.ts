import { describe, expect, it } from 'bun:test';
import { playOut, rebuildRig } from '../support/rebuild-rig.ts';

describe('which seat a ferret holds', () => {
  it('should be the newest seat of the task, open while its round is, and nothing for a ferret the loop never started', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = r.fakes.seated[0]?.ferret ?? '';

    expect(await r.seats.seatOf('F12', builder)).toEqual({ role: 'builder', generation: 1, round: 1, open: true });
    expect(await r.seats.seatOf('F12', 'fy-nobody')).toBeUndefined();
    expect(await r.seats.seatOf('F99', builder)).toBeUndefined();

    await playOut(r, {});

    expect(await r.seats.seatOf('F12', builder)).toEqual({ role: 'builder', generation: 1, round: 1, open: false });
  });
});

describe('a ferret that started after its loop ended', () => {
  it('should be stopped at once, and sits in no seat', async () => {
    const r = await rebuildRig();
    const start = r.fakes.loopFerrets.start;
    r.fakes.loopFerrets.start = async request => {
      const started = await start(request);
      await r.w.db.exec("UPDATE round_runs SET state = 'stopped' WHERE task = 'F12'");
      return started;
    };

    await r.tick();

    expect(r.fakes.stopped).toEqual(r.fakes.seated.map(each => each.ferret));
    expect(r.fakes.stopped).toHaveLength(1);
    expect((await r.run())?.state).toBe('stopped');
  });
});
