import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { DaemonMessage, Picture } from '@ferretry/plugin-remotes/contract';
import { PHONE_REFUSALS, PhoneRefused, WORKER_ANSWER_MS } from '../../contract/index.ts';
import { WorkerChannel } from '../../daemon/lib/worker-channel.ts';
import { type FakeWorker, fakeWorker, recordingLog } from '../support/phone-fixture.ts';

function channelOn(fake: FakeWorker = fakeWorker()) {
  const clock = fixedClock();
  const log = recordingLog();
  const seen = { phones: 0, ended: [] as string[], pictures: [] as Picture[], over: 0 };
  const channel = new WorkerChannel(fake.worker, clock, log, {
    phones: () => {
      seen.phones += 1;
    },
    ended: phone => seen.ended.push(phone),
    picture: picture => seen.pictures.push(picture),
    over: () => {
      seen.over += 1;
    },
  });
  return { channel, fake, clock, log, seen };
}

const open = (req: number): DaemonMessage => ({ t: 'open', req, phone: 'p0' });
const key = (): DaemonMessage => ({ t: 'key', phone: 'p0', key: 'home' });
/** The `req` of the one ask the worker heard. */
const reqOf = (fake: FakeWorker): number => {
  const message = fake.heard.splice(0).find(m => 'req' in m);
  if (message === undefined || !('req' in message)) throw new Error('the worker heard no ask');
  return message.req;
};

describe('the worker channel', () => {
  test('an ask is answered by the worker’s answer for that request, and the deadline stops running once it is', async () => {
    const { channel, fake, clock } = channelOn();
    const asking = channel.ask(open);
    fake.say({ t: 'result', req: reqOf(fake), ok: true });
    expect(await asking).toMatchObject({ t: 'result', ok: true });
    expect(clock.pending()).toBe(0);
  });

  test('an ask the worker never answers is refused as silent after the deadline, and a late answer is ignored', async () => {
    const { channel, fake, clock } = channelOn();
    const asking = channel.ask(open);
    const rejected = asking.then(
      () => undefined,
      (error: unknown) => error,
    );
    const req = reqOf(fake);
    await clock.advance(WORKER_ANSWER_MS);
    const error = await rejected;
    expect(error).toBeInstanceOf(PhoneRefused);
    expect((error as PhoneRefused).refusal).toBe(PHONE_REFUSALS.silent);
    fake.say({ t: 'result', req, ok: true });
    expect(clock.pending()).toBe(0);
  });

  test('no more than sixteen asks wait at once: the next is refused as busy, and an answer frees a place', async () => {
    const { channel, fake } = channelOn();
    const waiting = Array.from({ length: 16 }, () => channel.ask(open));
    await expect(channel.ask(open)).rejects.toThrow(PHONE_REFUSALS.busy.sentence);
    const reqs = fake.heard.splice(0).flatMap(m => ('req' in m ? [m.req] : []));
    expect(reqs).toHaveLength(16);
    for (const req of reqs) fake.say({ t: 'result', req, ok: true });
    await Promise.all(waiting);
    const again = channel.ask(open);
    fake.say({ t: 'result', req: reqOf(fake), ok: true });
    await again;
  });

  test('an ask that cannot be sent leaves nothing waiting and no timer behind', async () => {
    const { channel, clock } = channelOn();
    channel.close();
    await expect(channel.ask(open)).rejects.toThrow(PHONE_REFUSALS.gone.sentence);
    expect(clock.pending()).toBe(0);
  });

  test('closing ends the channel once: the link is no longer listened to, waiting asks are refused as gone, writes are refused', async () => {
    const { channel, fake, seen } = channelOn();
    const asking = channel.ask(open);
    const rejected = asking.then(
      () => undefined,
      (error: unknown) => error,
    );
    channel.close();
    channel.close();
    expect(((await rejected) as PhoneRefused).refusal).toBe(PHONE_REFUSALS.gone);
    expect(seen.over).toBe(1);
    expect(() => channel.send(key())).toThrow(PHONE_REFUSALS.gone.sentence);
    // The channel stopped listening: a frame from the worker now reaches nobody.
    fake.say({ t: 'ended', phone: 'p0' });
    expect(seen.ended).toEqual([]);
  });

  test('a link that takes a slice at a time is written to as it can, in order, and nothing is lost or repeated', () => {
    const fake = fakeWorker();
    const { channel } = channelOn(fake);
    fake.takeSlices(0);
    channel.send(key());
    channel.send({ t: 'text', phone: 'p0', text: 'hello' });
    expect(fake.heard).toEqual([]);
    fake.takeSlices(7);
    fake.becomeWritable();
    expect(fake.heard.map(m => m.t)).toEqual(['key', 'text']);
  });

  test('a link that is not keeping up gets input refused as busy rather than queued without end', () => {
    const fake = fakeWorker();
    const { channel } = channelOn(fake);
    fake.takeSlices(0);
    let refused: unknown;
    for (let sent = 0; sent < 2_000 && refused === undefined; sent += 1)
      try {
        channel.send({ t: 'text', phone: 'p0', text: 'x'.repeat(200) });
      } catch (error) {
        refused = error;
      }
    expect((refused as PhoneRefused).refusal).toBe(PHONE_REFUSALS.busy);
  });

  test('a frame that is not of this channel closes it: the worker’s link is ended, the operator is told, and nothing more is heard', () => {
    const { fake, log, seen } = channelOn();
    fake.sayRaw(new Uint8Array([0, 0, 0, 0]));
    expect(fake.ended()).toBe('bad');
    expect(log.warned).toEqual(['a worker channel was closed']);
    expect(seen.over).toBe(1);
    fake.say({ t: 'ended', phone: 'p0' });
    expect(seen.ended).toEqual([]);
  });

  test('what the worker says unasked reaches the events: its list, a phone that ended, and a picture', () => {
    const { fake, seen } = channelOn();
    fake.say({ t: 'phones', phones: [] });
    fake.say({ t: 'ended', phone: 'p0' });
    fake.sayPicture({ phone: 'p0', serial: 1, width: 10, height: 20, jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 1, 2]) });
    expect(seen.phones).toBe(1);
    expect(seen.ended).toEqual(['p0']);
    expect(seen.pictures.map(p => [p.phone, p.width, p.height])).toEqual([['p0', 10, 20]]);
  });

  test('the worker’s link going down ends the channel', () => {
    const { fake, seen } = channelOn();
    fake.drop();
    expect(seen.over).toBe(1);
  });
});
