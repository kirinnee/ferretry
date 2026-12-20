import { expect, test } from 'bun:test';
import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { composeWardenFeatures, mergeWardenRoutes } from '../../daemon/lib/feature-routes.ts';

const route: RouteHandler = async () => jsonResponse({});

test('feature routes and ordinary port members survive composition and reach the route merge', () => {
  const composed = composeWardenFeatures(
    [{ id: 'new', register: () => ({ routes: { 'POST /new': route }, port: { ordinary: true } }) }],
    {},
  );
  expect(composed.port).toEqual({ ordinary: true });
  expect(mergeWardenRoutes({ 'GET /old': route }, composed.routes)).toEqual({ 'GET /old': route, 'POST /new': route });
});

test('a feature serving nothing and one without a port remain valid', () => {
  expect(
    composeWardenFeatures(
      [
        { id: 'off', register: () => undefined },
        { id: 'route', register: () => ({ routes: { 'GET /new': route } }) },
      ],
      {},
    ).routes,
  ).toEqual({ 'GET /new': route });
});

for (const member of ['arm', 'routes']) {
  test(`a feature cannot overwrite the subsystem's ${member} member`, () => {
    expect(() =>
      composeWardenFeatures([{ id: 'conflict', register: () => ({ port: { [member]: undefined } }) }], {}),
    ).toThrow(`reserved port member ${member}`);
  });
}

test('a second feature route still fails composition', () => {
  expect(() =>
    composeWardenFeatures(
      ['a', 'b'].map(id => ({ id, register: () => ({ routes: { 'GET /same': route } }) })),
      {},
    ),
  ).toThrow('both serve route GET /same');
});

test('a feature cannot overwrite an existing subsystem route, even with the same handler', () => {
  expect(() => mergeWardenRoutes({ 'GET /same': route }, { 'GET /same': route })).toThrow(
    'both the subsystem and a feature',
  );
});

test('only own port members count, matching the feature composer', () => {
  const port = Object.create({ arm: () => {} });
  expect(composeWardenFeatures([{ id: 'inherited', register: () => ({ port }) }], {}).port).toEqual({});
});

test('a declared feature route is required at build and preserves its key in the merged type', () => {
  const merged = mergeWardenRoutes({}, { 'POST /new': route }, ['POST /new']);
  expect(merged['POST /new']).toBe(route);
  expect(() => mergeWardenRoutes({}, {}, ['POST /missing'])).toThrow('no feature serves required route POST /missing');
  expect(() => mergeWardenRoutes({}, Object.create({ 'POST /inherited': route }), ['POST /inherited'])).toThrow(
    'no feature serves required route POST /inherited',
  );
  expect(() => mergeWardenRoutes({}, { 'POST /invalid': undefined } as never, ['POST /invalid'])).toThrow(
    'no feature serves required route POST /invalid',
  );
});
