import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { device, ferret, owner, testHost } from '@ferretry/kernel/testing';
import remotes from '@ferretry/plugin-remotes/daemon';
import {
  PHONE_REFUSALS,
  PICTURE_CHUNK_HEADER_BYTES,
  PhonesAnswerSchema,
  TreeAnswerSchema,
} from '../../contract/index.ts';
import devices from '../../daemon/index.ts';
import { IPHONE, PIXEL, WORKER, linkWorker } from '../support/fake-worker.ts';

const VIEWER = device('phone-1', ['device.use', 'device.configure']);
const SEER = device('phone-2', ['device.use']);
const base = `/v1/devices/${WORKER}/${PIXEL.id}`;

/** Gate is faked (its admission is the test host's own); what the plugin hands it to record is kept to be read. */
const audits: AuditDraft[] = [];
const gate = { audit: async (draft: AuditDraft) => void audits.push(draft), policy: () => undefined };

async function machine() {
  audits.length = 0;
  const host = await testHost({ plugins: [remotes, devices], fakes: { gate } });
  const worker = await linkWorker(host, ['android']);
  worker.send({ t: 'phones', phones: [PIXEL] });
  return { host, worker };
}

/** The offset-0 chunks of a stream, as (serial, first byte after the JPEG magic): which pictures STARTED. */
const started = (frames: readonly (string | Uint8Array)[]) =>
  frames
    .filter((f): f is Uint8Array => typeof f !== 'string')
    .filter(chunk => new DataView(chunk.buffer, chunk.byteOffset).getUint32(13, false) === 0)
    .map(chunk => chunk[PICTURE_CHUNK_HEADER_BYTES + 3]);

/** Opens the phone with a worker that says yes. */
async function openPhone(m: Awaited<ReturnType<typeof machine>>) {
  const opened = m.host.request('POST', `${base}/open`, { as: VIEWER });
  await m.worker.answer(message => (message.t === 'open' ? { t: 'result', req: message.req, ok: true } : undefined));
  return await opened;
}

describe('a phone over a real worker link', () => {
  test('the list shows the worker’s phones; open starts a screen; a picture streams newest-first; a tap reaches the worker; close ends it', async () => {
    const m = await machine();
    const list = PhonesAnswerSchema.parse((await m.host.request('GET', '/v1/devices', { as: SEER })).json()).phones;
    expect(list).toEqual([
      { ...PIXEL, worker: WORKER, workerName: 'android vm', open: false, holder: 'free', heldByYou: false },
    ]);

    const opened = await openPhone(m);
    expect(opened.status).toBe(200);
    expect(opened.json()).toMatchObject({ id: PIXEL.id, open: true });

    const stream = await m.host.socket(`${base}/stream`, { as: SEER });
    expect(stream.response).toBeUndefined();
    // Five pictures arrive faster than the pace: only the newest is shown, and nothing queues up.
    for (const mark of [1, 2, 3, 4, 5]) m.worker.picture(PIXEL.id, mark, mark);
    await m.host.clock.advance(200);
    expect(started(stream.frames).at(-1)).toBe(5);
    expect(started(stream.frames).length).toBeLessThan(5);

    stream.handler?.fromClient(JSON.stringify({ t: 'touch', action: 'down', pointer: 0, x: 540, y: 1200 }));
    stream.handler?.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(m.worker.heard()).toEqual([
      { t: 'touch', phone: PIXEL.id, action: 'down', pointer: 0, x: 540, y: 1200 },
      { t: 'key', phone: PIXEL.id, key: 'home' },
    ]);

    const closing = m.host.request('POST', `${base}/close`, { as: VIEWER });
    await m.worker.answer(message => (message.t === 'close' ? { t: 'result', req: message.req, ok: true } : undefined));
    expect((await closing).status).toBe(200);
    expect(stream.closed?.reason).toBe('This phone was closed.');
    // Who opened and closed which phone is on the record: ids only, never a picture.
    expect(audits.map(draft => [String(draft.event), draft.subject, draft.outcome])).toEqual([
      ['phone.opened', `${WORKER}/${PIXEL.id}`, 'succeeded'],
      ['phone.closed', `${WORKER}/${PIXEL.id}`, 'succeeded'],
    ]);
    await m.host.stop();
  });

  test('the text tree is asked of the worker and answered; a person can take over and hand back', async () => {
    const m = await machine();
    await openPhone(m);
    const asking = m.host.request('GET', `${base}/tree`, { as: SEER });
    await m.worker.answer(message =>
      message.t === 'tree'
        ? {
            t: 'tree',
            req: message.req,
            nodes: [{ ref: 'n1', role: 'button', label: 'Sign in', bounds: [0, 0, 10, 10] }],
          }
        : undefined,
    );
    const tree = TreeAnswerSchema.parse((await asking).json());
    expect(tree.nodes[0]).toMatchObject({ ref: 'n1', label: 'Sign in' });

    const taken = await m.host.request('POST', `${base}/control`, { as: SEER, body: { act: 'take-over' } });
    expect(taken.json()).toEqual({ holder: 'person' });
    const listed = PhonesAnswerSchema.parse((await m.host.request('GET', '/v1/devices', { as: SEER })).json()).phones;
    expect(listed[0]).toMatchObject({ holder: 'person', heldByYou: true });
    // Another paired device sees that the phone is held, but is not the holder, and may neither drive nor take it.
    const other = PhonesAnswerSchema.parse((await m.host.request('GET', '/v1/devices', { as: VIEWER })).json()).phones;
    expect(other[0]).toMatchObject({ holder: 'person', heldByYou: false });
    const stolen = await m.host.request('POST', `${base}/control`, { as: VIEWER, body: { act: 'take-over' } });
    expect(stolen.status).toBe(409);
    expect(stolen.json()).toMatchObject({ code: 'held_by_other' });
    const stream = await m.host.socket(`${base}/stream`, { as: VIEWER });
    stream.handler?.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(stream.closed?.reason).toBe(PHONE_REFUSALS.heldByOther.sentence);
    expect(m.worker.heard()).toEqual([]);
    const mine = await m.host.socket(`${base}/stream`, { as: SEER });
    mine.handler?.fromClient(JSON.stringify({ t: 'key', key: 'home' }));
    expect(m.worker.heard()).toEqual([{ t: 'key', phone: PIXEL.id, key: 'home' }]);
    expect((await m.host.request('POST', `${base}/control`, { as: SEER, body: { act: 'hand-back' } })).json()).toEqual({
      holder: 'free',
    });
    await m.host.stop();
  });

  test('a device without `device` is refused everywhere, use alone cannot open or close, and a ferret is not admitted', async () => {
    const m = await machine();
    const nobody = device('phone-3', ['terminal.use', 'fleet.use']);
    for (const [method, path] of [
      ['GET', '/v1/devices'],
      ['POST', `${base}/open`],
      ['POST', `${base}/close`],
      ['POST', `${base}/control`],
      ['GET', `${base}/tree`],
    ] as const)
      expect(
        (await m.host.request(method, path, { as: nobody, body: method === 'POST' ? { act: 'take-over' } : undefined }))
          .status,
      ).toBe(403);
    expect((await m.host.socket(`${base}/stream`, { as: nobody })).response?.status).toBe(403);
    // Viewing and driving are `use`; starting and stopping a screen is `configure`.
    expect((await m.host.request('POST', `${base}/open`, { as: SEER })).status).toBe(403);
    expect((await m.host.request('POST', `${base}/close`, { as: SEER })).status).toBe(403);
    // A ferret's credential holds no grants, so a phone route open to it would need no grant at all: none is open to it.
    for (const [method, path] of [
      ['GET', '/v1/devices'],
      ['POST', `${base}/open`],
      ['GET', `${base}/tree`],
    ] as const)
      expect((await m.host.request(method, path, { as: ferret('F1') })).status).toBe(403);
    expect((await m.host.socket(`${base}/stream`, { as: ferret('F1') })).response?.status).toBe(403);
    expect(m.worker.heard()).toEqual([]);
    await m.host.stop();
  });

  test('an offline worker or a missing phone refuses with a sentence; the worker’s own refusal and silence do too', async () => {
    const m = await machine();
    const missing = await m.host.request('POST', `/v1/devices/${WORKER}/nope/open`, { as: VIEWER });
    expect(missing.status).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'no_phone', error: 'That worker does not list that phone.' });
    const offline = await m.host.request('POST', `/v1/devices/fy_device_id_${'z'.repeat(22)}/${PIXEL.id}/open`, {
      as: VIEWER,
    });
    expect(offline.json()).toMatchObject({ code: 'worker_offline', error: 'That worker is not connected right now.' });
    expect((await m.host.request('GET', `${base}/tree`, { as: SEER })).json()).toMatchObject({ code: 'not_open' });
    expect((await m.host.socket(`${base}/stream`, { as: SEER })).response?.status).toBe(409);
    expect((await m.host.request('POST', '/v1/devices/a%2Fb/x/open', { as: VIEWER })).status).toBe(404);

    const refused = m.host.request('POST', `${base}/open`, { as: VIEWER });
    await m.worker.answer(message =>
      message.t === 'open'
        ? { t: 'result', req: message.req, ok: false, sentence: 'The emulator is not booted.' }
        : undefined,
    );
    expect((await refused).json()).toMatchObject({
      code: 'worker_refused',
      error: 'The worker could not do that. The emulator is not booted.',
    });

    const silent = m.host.request('POST', `${base}/open`, { as: VIEWER });
    await m.worker.answer(() => undefined);
    await m.host.clock.advance(10_001);
    expect((await silent).json()).toMatchObject({ code: 'worker_silent' });
    await m.host.stop();
  });

  test('a worker only lists phones it offered, only opened phones get pictures, and a bad frame closes its link', async () => {
    const host = await testHost({ plugins: [remotes, devices], fakes: { gate } });
    const worker = await linkWorker(host, ['ios']);
    worker.send({ t: 'phones', phones: [PIXEL, IPHONE] });
    const listed = PhonesAnswerSchema.parse((await host.request('GET', '/v1/devices', { as: SEER })).json()).phones;
    expect(listed.map(phone => phone.id)).toEqual([IPHONE.id]);
    worker.picture(IPHONE.id, 1, 1); // not opened: dropped, nothing breaks
    worker.link.handler?.fromClient(new Uint8Array([0, 0, 0, 0]));
    expect(worker.link.closed).toBeDefined();
    expect(PhonesAnswerSchema.parse((await host.request('GET', '/v1/devices', { as: SEER })).json()).phones).toEqual(
      [],
    );
    await host.stop();
  });

  test('when the worker goes (its link ends) its screens end with a sentence, and its phones leave the list', async () => {
    const m = await machine();
    await openPhone(m);
    const stream = await m.host.socket(`${base}/stream`, { as: SEER });
    m.worker.link.handler?.close();
    expect(stream.closed?.reason).toBe('The worker disconnected.');
    expect(
      PhonesAnswerSchema.parse((await m.host.request('GET', '/v1/devices', { as: owner() })).json()).phones,
    ).toEqual([]);
    await m.host.stop();
  });

  test('input that is not a touch, key or text ends the stream; a binary frame too', async () => {
    const m = await machine();
    await openPhone(m);
    for (const bad of [
      '{"t":"touch"}',
      'not json',
      JSON.stringify({ t: 'key', key: 'power' }),
      new Uint8Array([1, 2]),
    ]) {
      const stream = await m.host.socket(`${base}/stream`, { as: SEER });
      stream.handler?.fromClient(bad);
      expect([stream.closed?.code, stream.closed?.reason]).toEqual([4400, expect.any(String)]);
    }
    expect(m.worker.heard()).toEqual([]);
    await m.host.stop();
  });
});
