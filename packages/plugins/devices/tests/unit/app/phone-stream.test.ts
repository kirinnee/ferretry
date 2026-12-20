import { describe, expect, it } from 'bun:test';
import { encodePictureChunks } from '../../../contract/index.ts';
import { openPhoneStream, type StreamState } from '../../../app/lib/phone-stream.ts';
import type { PhonePicture } from '../../../app/lib/picture-reader.ts';
import { phoneClient } from '../../support/app-client.ts';

const address = { worker: 'w1', id: 'emu-1' };
const open = (client: ReturnType<typeof phoneClient>['client'], confirm = false) => {
  const states: StreamState[] = [];
  const pictures: PhonePicture[] = [];
  const stream = openPhoneStream(
    client,
    address,
    { onPicture: picture => pictures.push(picture), onState: state => states.push(state) },
    confirm,
  );
  return { stream, states, pictures };
};

describe('one phone’s stream', () => {
  it('opens the phone’s stream route, goes live, and hands up whole pictures', () => {
    const fake = phoneClient(() => undefined);
    const { states, pictures } = open(fake.client);
    expect(fake.opened[0]).toEqual({
      key: 'GET /v1/devices/:worker/:phone/stream',
      params: { worker: 'w1', phone: 'emu-1' },
      confirm: false,
    });
    fake.daemon.open();
    for (const chunk of encodePictureChunks(1, 10, 20, new Uint8Array([1, 2, 3]))) fake.daemon.frame(chunk);
    fake.daemon.frame('text is not a picture');
    expect(states.map(state => state.state)).toEqual(['connecting', 'live']);
    expect(pictures).toHaveLength(1);
  });

  it('sends input only while it is open, as small JSON', () => {
    const fake = phoneClient(() => undefined);
    const { stream } = open(fake.client);
    stream.send({ t: 'key', key: 'home' });
    expect(fake.sent).toEqual([]);
    fake.daemon.open();
    stream.send({ t: 'key', key: 'home' });
    expect(fake.sent).toEqual(['{"t":"key","key":"home"}']);
  });

  it('says the grant sentence when the daemon refuses, and asks for the passkey only on a retry press', () => {
    const fake = phoneClient(() => undefined);
    const { states } = open(fake.client, true);
    expect(fake.opened[0]?.confirm).toBe(true);
    fake.daemon.close('refused', undefined, { status: 403, body: {} });
    const last = states.at(-1);
    expect(last).toMatchObject({ state: 'ended', refused: true });
    expect(last?.state === 'ended' && last.sentence).toContain('"device" grant');
  });

  it('treats a 1008 close as a refusal, and any other close with its own sentence', () => {
    const closed = phoneClient(() => undefined);
    const first = open(closed.client);
    closed.daemon.close('', 1008);
    expect(first.states.at(-1)).toMatchObject({ state: 'ended', refused: true });

    const gone = phoneClient(() => undefined);
    const second = open(gone.client);
    gone.daemon.close('The worker disconnected.', 1000);
    gone.daemon.close('again', 1000);
    expect(second.states.at(-1)).toEqual({ state: 'ended', sentence: 'The worker disconnected.', refused: false });
    expect(second.states.filter(state => state.state === 'ended')).toHaveLength(1);

    const silent = phoneClient(() => undefined);
    const third = open(silent.client);
    silent.daemon.close('', 1006);
    expect(third.states.at(-1)).toMatchObject({ sentence: 'The phone screen ended.' });
  });

  it('closes quietly on purpose, and is silent afterwards', () => {
    const fake = phoneClient(() => undefined);
    const { stream, states } = open(fake.client);
    stream.close();
    fake.daemon.close('late', 1000);
    expect(fake.closes[0]?.code).toBe(1000);
    expect(states.map(state => state.state)).toEqual(['connecting']);
  });

  it('says so when this client cannot open a stream, or opening throws', () => {
    const none = open({ ...phoneClient(() => undefined).client, socket: undefined });
    expect(none.states.at(-1)).toMatchObject({ state: 'ended', refused: false });
    none.stream.send({ t: 'key', key: 'home' });
    none.stream.close();
    const broken = open({
      ...phoneClient(() => undefined).client,
      socket: () => {
        throw new Error('contract hash changed');
      },
    });
    expect(broken.states.at(-1)).toMatchObject({ state: 'ended', sentence: 'contract hash changed' });
  });
});
