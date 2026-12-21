import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type Redaction } from '@ferretry/kernel/contract';
import { PHONE_AUDIT, PHONE_REFUSALS } from '../../contract/index.ts';
import { deviceRoutes, viewerSocket } from '../../daemon/lib/routes.ts';
import { phoneService } from '../support/phone-fixture.ts';

const redaction: Redaction = {
  read: async fn => fn({ text: (s: string) => s.replaceAll('hunter2', '[secret]') } as never),
};

interface Credential {
  tokenClass: string;
  principal?: { holder: string };
}

function call(parameters: Record<string, string>, body?: unknown, credential?: Credential): CallContext {
  return {
    params: new Map(Object.entries(parameters)),
    request: { text: async () => (body === undefined ? '' : JSON.stringify(body)) },
    ...(credential === undefined ? {} : { credential }),
  } as never;
}

const refusal = async (promise: Promise<unknown>): Promise<ApiError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('the route did not refuse');
};

const body = (response: unknown): unknown => JSON.parse((response as { body: string }).body);

async function routed() {
  const fixture = phoneService();
  const w = fixture.link('w1', 1);
  const audited: AuditDraft[] = [];
  const routes = deviceRoutes(fixture.service, redaction, async draft => {
    audited.push(draft);
  });
  return { ...fixture, w, routes, audited };
}
const phone0 = { worker: 'w1', phone: 'p0' };
const device: Credential = { tokenClass: 'device', principal: { holder: 'fy_device_id_x' } };

describe('the device routes', () => {
  test('GET /v1/devices lists every phone with the worker it is on and whether a screen of it is open', async () => {
    const { routes } = await routed();
    const answer = body(await routes['GET /v1/devices'](call({}))) as {
      phones: { id: string; open: boolean; worker: string }[];
    };
    expect(answer.phones.map(p => [p.worker, p.id, p.open])).toEqual([['w1', 'p0', false]]);
  });

  test('open and close answer with the phone and are audited with who did them, as admission proved it', async () => {
    const { routes, w, audited } = await routed();
    const opening = routes['POST /v1/devices/:worker/:phone/open'](call(phone0, undefined, device));
    w.autoYes()();
    expect(body(await opening)).toMatchObject({ id: 'p0', open: true });
    const closing = routes['POST /v1/devices/:worker/:phone/close'](call(phone0, undefined, { tokenClass: 'admin' }));
    w.autoYes()();
    expect(body(await closing)).toEqual({ closed: true });
    expect(audited).toMatchObject([
      {
        event: PHONE_AUDIT.opened,
        actor: { kind: 'device', deviceId: 'fy_device_id_x' },
        subject: 'w1/p0',
        outcome: 'succeeded',
        detail: { kind: 'android' },
      },
      { event: PHONE_AUDIT.closed, actor: { kind: 'host' }, subject: 'w1/p0', outcome: 'succeeded' },
    ]);
  });

  test('take-over and hand-back answer who holds the phone, and are audited with the act; a body that is not a control is refused', async () => {
    const { routes, w, open, audited } = await routed();
    await open(w, 'p0');
    const taken = await routes['POST /v1/devices/:worker/:phone/control'](call(phone0, { act: 'take-over' }, device));
    expect(body(taken)).toEqual({ holder: 'person' });
    const handed = await routes['POST /v1/devices/:worker/:phone/control'](call(phone0, { act: 'hand-back' }, device));
    expect(body(handed)).toEqual({ holder: 'free' });
    expect(audited.map(a => [a.event, a.detail])).toEqual([
      [PHONE_AUDIT.control, { act: 'take-over' }],
      [PHONE_AUDIT.control, { act: 'hand-back' }],
    ]);
    await expect(
      routes['POST /v1/devices/:worker/:phone/control'](call(phone0, { act: 'explode' }, device)),
    ).rejects.toThrow();
    expect(audited).toHaveLength(2);
  });

  test('the list tells only the device that took a phone over that it holds it, and a second device cannot take it or hand it back', async () => {
    const { routes, w, open } = await routed();
    await open(w, 'p0');
    const other: Credential = { tokenClass: 'device', principal: { holder: 'fy_device_id_y' } };
    const control = (act: string, as: Credential) =>
      routes['POST /v1/devices/:worker/:phone/control'](call(phone0, { act }, as));
    const held = async (as: Credential) =>
      (body(await routes['GET /v1/devices'](call({}, undefined, as))) as { phones: { heldByYou: boolean }[] }).phones[0]
        ?.heldByYou;
    await control('take-over', device);
    expect([await held(device), await held(other)]).toEqual([true, false]);
    for (const act of ['take-over', 'hand-back']) {
      const refused = await refusal(control(act, other));
      expect([refused.status, refused.code]).toEqual([
        PHONE_REFUSALS.heldByOther.status,
        PHONE_REFUSALS.heldByOther.code,
      ]);
    }
    await control('hand-back', device);
    expect([await held(device), await held(other)]).toEqual([false, false]);
  });

  test('the tree is read inside one redaction scope: a secret on the phone’s screen is masked in its labels', async () => {
    const { routes, w, open } = await routed();
    await open(w, 'p0');
    const reading = routes['GET /v1/devices/:worker/:phone/tree'](call(phone0, undefined, device));
    const asked = w.heard.splice(0).find(m => m.t === 'tree');
    if (asked === undefined || !('req' in asked)) throw new Error('no tree ask');
    w.say({
      t: 'tree',
      req: asked.req,
      nodes: [{ ref: 'n1', role: 'text', label: 'password hunter2', bounds: [0, 0, 5, 5] }],
    });
    expect(body(await reading)).toEqual({
      nodes: [{ ref: 'n1', role: 'text', label: 'password [secret]', bounds: [0, 0, 5, 5] }],
    });
  });

  test('a refusal reaches the caller as its status, its code and one fixed sentence, and is not audited', async () => {
    const { routes, audited } = await routed();
    const closed = await refusal(routes['POST /v1/devices/:worker/:phone/control'](call(phone0, { act: 'take-over' })));
    expect([closed.status, closed.code, closed.message]).toEqual([
      PHONE_REFUSALS.notOpen.status,
      PHONE_REFUSALS.notOpen.code,
      PHONE_REFUSALS.notOpen.sentence,
    ]);
    const unknown = await refusal(
      routes['POST /v1/devices/:worker/:phone/open'](call({ worker: 'nobody', phone: 'p0' })),
    );
    expect(unknown.status).toBe(PHONE_REFUSALS.noWorker.status);
    expect(audited).toEqual([]);
  });

  test('a worker or phone name that is not a plain handle is refused before anything looks it up', async () => {
    const { routes } = await routed();
    const handles: Record<string, string>[] = [
      { worker: 'w1', phone: 'a/b' },
      { worker: 'w1', phone: '%2e%2e' },
      { worker: 'w 1', phone: 'p0' },
      { worker: 'w1', phone: 'x'.repeat(65) },
      { worker: 'w1', phone: '%' },
      {},
    ];
    for (const bad of handles) {
      const error = await refusal(routes['POST /v1/devices/:worker/:phone/open'](call(bad)));
      expect([error.status, error.code]).toEqual([404, 'no_phone']);
    }
  });

  test('a failure that is not a refusal is not turned into one: it goes up as it is', async () => {
    const { routes, service } = await routed();
    service.open = async () => {
      throw new TypeError('a bug');
    };
    await expect(routes['POST /v1/devices/:worker/:phone/open'](call(phone0))).rejects.toThrow('a bug');
  });
});

describe('the viewer socket', () => {
  test('is accepted for an open phone, before the socket opens, and gives a viewer', async () => {
    const { service, w, open } = await routed();
    await open(w, 'p0');
    const attach = await viewerSocket(service)(call(phone0));
    const closes: number[] = [];
    const handler = await attach({ send: () => 1, close: code => closes.push(code), bufferedBytes: () => 0 });
    await handler.open();
    expect(closes).toEqual([]);
    handler.close();
  });

  test('is refused with a status and a sentence, not a close: an unknown phone is 404 and a phone not opened is 409', async () => {
    const { service } = await routed();
    const unknown = await refusal(viewerSocket(service)(call({ worker: 'w1', phone: 'zz' })));
    expect([unknown.status, unknown.code]).toEqual([404, 'no_phone']);
    const closed = await refusal(viewerSocket(service)(call(phone0)));
    expect([closed.status, closed.code, closed.message]).toEqual([409, 'not_open', 'Open the phone first.']);
    const odd = await refusal(viewerSocket(service)(call({ worker: 'w1', phone: 'a/b' })));
    expect(odd.status).toBe(404);
  });

  test('a stream is its device: the screen of the device that took the phone over drives it, another device’s screen is closed with the sentence', async () => {
    const { routes, service, w, open } = await routed();
    await open(w, 'p0');
    const other: Credential = { tokenClass: 'device', principal: { holder: 'fy_device_id_y' } };
    await routes['POST /v1/devices/:worker/:phone/control'](call(phone0, { act: 'take-over' }, device));
    const attachAs = async (as: Credential) => {
      const closes: [number, string | undefined][] = [];
      const handler = await (await viewerSocket(service)(call(phone0, undefined, as)))({
        send: () => 1,
        close: (code, why) => closes.push([code, why]),
        bufferedBytes: () => 0,
      });
      await handler.open();
      return { handler, closes };
    };
    const touch = JSON.stringify({ t: 'touch', action: 'down', pointer: 0, x: 1, y: 2 });
    const holder = await attachAs(device);
    const stranger = await attachAs(other);
    w.heard.splice(0);
    holder.handler.fromClient(touch);
    expect(holder.closes).toEqual([]);
    expect(w.heard).toMatchObject([{ t: 'touch', phone: 'p0', x: 1, y: 2 }]);
    w.heard.splice(0);
    stranger.handler.fromClient(touch);
    expect(stranger.closes).toEqual([[1008, PHONE_REFUSALS.heldByOther.sentence.slice(0, 120)]]);
    expect(w.heard).toEqual([]);
  });
});
