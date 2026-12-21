import { expect, test } from 'bun:test';
import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { contributeRoutes, mergeWardenRoutes } from '../../daemon/lib/feature-routes.ts';

const route: RouteHandler = async () => jsonResponse({});

test('a feature adds its routes to the host registry, which then reaches the route merge', () => {
  const registry: Record<string, RouteHandler> = {};
  contributeRoutes(registry, { 'POST /new': route });
  expect(mergeWardenRoutes({ 'GET /old': route }, registry)).toEqual({ 'GET /old': route, 'POST /new': route });
});

test('a host without a registry (a test host) takes no routes and fails nothing', () => {
  expect(() => contributeRoutes(undefined, { 'POST /new': route })).not.toThrow();
});

test('a second feature serving the same route fails the build', () => {
  const registry: Record<string, RouteHandler> = {};
  contributeRoutes(registry, { 'GET /same': route });
  expect(() => contributeRoutes(registry, { 'GET /same': route })).toThrow('two features serve route GET /same');
});

test('a feature cannot overwrite an existing subsystem route, even with the same handler', () => {
  expect(() => mergeWardenRoutes({ 'GET /same': route }, { 'GET /same': route })).toThrow(
    'both the subsystem and a feature',
  );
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
