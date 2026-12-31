/**
 * EVERY ROUTE THAT IS MARKED "ONLY A FERRET CALLS IT" (`RouteDescriptor.ferretOnly`) REFUSES A PERSON, whatever they call from: the mark takes the route out of
 * the number by which an open page knows it is too old, and that is right only while no page can use it. The real manifests, the kernel's real dispatcher
 * and handlers, the real `GateAdmission`.
 */
import { expect, test } from 'bun:test';
import { type ApiRequest, headersFrom, type PluginId, type RouteDescriptor } from '@ferretry/kernel/contract';
import { Dispatcher } from '../../../../kernel/host/dispatch.ts';
import { kernelRoutes } from '../../../../kernel/host/kernel-half.ts';
import { ADMIN, carried, declaredRoutes, FERRET_TOKEN, local, request, world } from './support.ts';

const marked = [...(await declaredRoutes()).values()].filter(
  route => (route as RouteDescriptor).ferretOnly !== undefined,
) as readonly RouteDescriptor[];

function machine() {
  const w = world();
  w.enrol('phone');
  const asked: unknown[] = [];
  const handlers = kernelRoutes({
    config: {},
    switching: {},
    retention: {},
    bypass: {
      ask: async (...given: unknown[]) => {
        asked.push(given.slice(0, 2));
        return 'The owner is asked.';
      },
    },
  } as never) as Readonly<Record<string, unknown>>;
  const dispatcher = new Dispatcher(
    {
      admission: () => w.gate,
      outputGuard: () => ({ stamp: () => 1, stillShowable: () => true }) as never,
      version: '5.0.0',
    },
    {
      sockets: [],
      memberRoutes: [],
      routes: marked.map(route => ({
        ...route,
        idempotent: undefined as never,
        owner: { plugin: 'kernel' as PluginId, title: 'Ferretry', serving: () => ({ kind: 'serving' as const }) },
        handle: handlers[`${route.method} ${route.path}`] as never,
      })),
    },
  );
  const send = async (route: RouteDescriptor, from: Parameters<typeof request>[0]) => {
    const bearer = from?.bearer;
    const answer = await dispatcher.dispatch({
      ...request({ method: route.method, path: route.path, ...from }),
      ...(bearer === undefined ? {} : { headers: headersFrom({ authorization: `Bearer ${bearer}` }) }),
      text: async () => '{"code":"a1b2c3","why":"It is needed."}',
    } as ApiRequest);
    return { status: answer.status, body: JSON.parse(answer.body) as { code?: string; told?: string } };
  };
  return { send, asked };
}

test('a person is refused at every marked route, on the host and from a paired device, and so is a call with no credential', async () => {
  expect(marked.map(({ method, path }) => `${method} ${path}`)).toEqual(['POST /v1/bypass']);
  for (const route of marked) {
    const { send, asked } = machine();
    const onHost = await send(route, { bearer: ADMIN, arrival: local(true) });
    expect([onHost.status, onHost.body.code]).toEqual([403, 'ferret_only']);
    const phone = await send(route, { device: 'phone', arrival: carried() });
    expect([phone.status, phone.body.code]).toEqual([403, 'ferret_only']);
    expect((await send(route, { arrival: local(true) })).status).toBe(401);
    expect((await send(route, { bearer: `fys_${'z'.repeat(43)}`, arrival: local(true) })).status).toBe(401);
    expect(asked).toEqual([]);
  }
});

test('a ferret with its own credential asks, over the same door', async () => {
  const { send, asked } = machine();
  const answer = await send(marked[0] as RouteDescriptor, { bearer: FERRET_TOKEN, arrival: local(true) });
  expect([answer.status, answer.body.told]).toEqual([200, 'The owner is asked.']);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toEqual([{ code: 'a1b2c3', why: 'It is needed.' }, expect.any(String)]);
});
