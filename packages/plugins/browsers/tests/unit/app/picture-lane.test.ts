import { describe, expect, it } from 'bun:test';
import { type LanePicture, PictureLane } from '../../../app/lib/picture-lane.ts';

/** Pictures reach the screen in order, one decode and one waiting picture at most, and whatever is dropped gives its URL up at once. */

interface Pic extends LanePicture {
  readonly page: string;
}

function rig() {
  const screen = { scale: 1, arrival: 0 };
  const shown: string[] = [];
  const released: string[] = [];
  const decodes: { url: string; settle: (ok: boolean) => void }[] = [];
  const state = { page: 'a' };
  const lane = new PictureLane<Pic>({
    preload: async url =>
      await new Promise<void>((resolve, reject) => {
        decodes.push({ url, settle: ok => (ok ? resolve() : reject(new Error('could not decode'))) });
      }),
    release: url => released.push(url),
    show: picture => {
      shown.push(picture.url);
      screen.scale = picture.scale;
      screen.arrival = picture.arrival;
    },
    onScreen: () => screen,
    current: picture => picture.page === state.page,
  });
  let arrivals = 0;
  const picture = (url: string, scale: number, page = 'a'): Pic => {
    arrivals += 1;
    return { url, scale, arrival: arrivals, page };
  };
  const flush = async () => await new Promise<void>(resolve => setTimeout(resolve, 0));
  return { lane, screen, shown, released, decodes, state, picture, flush };
}

describe('PictureLane', () => {
  it('should show a picture at the scale on screen at once, with no decode', () => {
    const { lane, shown, decodes, picture } = rig();
    lane.offer(picture('p1', 1));
    expect(shown).toEqual(['p1']);
    expect(decodes).toHaveLength(0);
  });

  it('should decode a picture of another scale before showing it, and show it when it is done', async () => {
    const { lane, shown, decodes, picture, flush } = rig();
    lane.offer(picture('sharp', 2));
    expect(shown).toEqual([]);
    expect(decodes.map(each => each.url)).toEqual(['sharp']);
    decodes[0]?.settle(true);
    await flush();
    expect(shown).toEqual(['sharp']);
  });

  it('should show a picture whose decode failed, rather than hold the screen back', async () => {
    const { lane, shown, decodes, picture, flush } = rig();
    lane.offer(picture('sharp', 2));
    decodes[0]?.settle(false);
    await flush();
    expect(shown).toEqual(['sharp']);
  });

  it('should keep one decode and one waiting picture however fast pictures arrive, giving the replaced ones up at once', async () => {
    // Arrange: a sharp picture is on screen and the page starts to move
    const { lane, shown, released, decodes, picture, flush } = rig();
    lane.offer(picture('sharp', 2));
    decodes[0]?.settle(true);
    await flush();

    // Act: soft pictures arrive faster than they decode
    for (const url of ['m1', 'm2', 'm3', 'm4']) lane.offer(picture(url, 1));

    // Assert: the decode in progress is the only one; the waiting picture is the newest; the ones it replaced are gone already
    expect(decodes.map(each => each.url)).toEqual(['sharp', 'm1']);
    expect(released).toEqual(['m2', 'm3']);
    decodes[1]?.settle(true);
    await flush();
    // The finished decode advances the screen (it is newer than what is on it), then the waiting picture follows at the new scale
    expect(shown).toEqual(['sharp', 'm1', 'm4']);
    expect(decodes).toHaveLength(2);
  });

  it('should decode a waiting picture of yet another scale after the finished one is shown', async () => {
    const { lane, shown, decodes, picture, flush } = rig();
    lane.offer(picture('a2', 2));
    lane.offer(picture('a3', 3));
    decodes[0]?.settle(true);
    await flush();
    expect(shown).toEqual(['a2']);
    expect(decodes.map(each => each.url)).toEqual(['a2', 'a3']);
    decodes[1]?.settle(true);
    await flush();
    expect(shown).toEqual(['a2', 'a3']);
  });

  it('should give up a decode that a newer picture at the scale on screen overtook, and the waiting one older than it', async () => {
    const { lane, shown, released, decodes, picture, flush } = rig();
    lane.offer(picture('sharp', 2));
    lane.offer(picture('waiting', 3));
    lane.offer(picture('newer', 1));
    expect(shown).toEqual(['newer']);
    expect(released).toEqual(['waiting']);
    decodes[0]?.settle(true);
    await flush();
    expect(shown).toEqual(['newer']);
    expect(released).toEqual(['waiting', 'sharp']);
  });

  it('should drop a picture that is not of the current page and one no newer than the screen', () => {
    const { lane, shown, released, state, picture } = rig();
    state.page = 'b';
    lane.offer(picture('stale-page', 1, 'a'));
    state.page = 'a';
    lane.offer(picture('first', 1));
    lane.offer({ url: 'older', scale: 1, arrival: 0, page: 'a' });
    expect(shown).toEqual(['first']);
    expect(released).toEqual(['stale-page', 'older']);
  });

  it('should give up everything pending on drop, and do nothing when a decode finishes later', async () => {
    const { lane, shown, released, decodes, picture, flush } = rig();
    lane.offer(picture('sharp', 2));
    lane.offer(picture('waiting', 3));
    lane.drop();
    expect(released).toEqual(['sharp', 'waiting']);
    decodes[0]?.settle(true);
    await flush();
    expect(shown).toEqual([]);
    expect(released).toEqual(['sharp', 'waiting']);
    // Dropping an empty lane is harmless, and the lane works again
    lane.drop();
    lane.offer(picture('after', 1));
    expect(shown).toEqual(['after']);
  });

  it('should give up a finished decode whose page changed meanwhile, and promote nothing stale', async () => {
    const { lane, shown, released, decodes, state, picture, flush } = rig();
    lane.offer(picture('sharp', 2));
    lane.offer(picture('waiting', 3));
    state.page = 'b';
    decodes[0]?.settle(true);
    await flush();
    expect(shown).toEqual([]);
    expect(released).toEqual(['sharp', 'waiting']);
  });
});
