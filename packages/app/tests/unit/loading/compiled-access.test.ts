import { expect, test } from 'bun:test';
import { defineEvent } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { compiledAccess } from '../../../src/loading/compiled-access.ts';
import { surface } from '../client/fixtures.ts';
import { entry } from './support.ts';

const client: PluginClient = { call: async <T>() => null as T, subscribe: () => () => undefined };

test('compiled authority contains only the plugin and its compiled dependencies on this daemon', () => {
  const other = surface('other', { routes: ['GET /v1/other/list'] });
  const tick = defineEvent('notes.tick', z.string());
  const initial = surface('notes', { routes: ['GET /v1/notes/list'] });
  const notes = { ...initial, consumes: ['board'], manifest: { ...initial.manifest, data: { publishes: [tick] } } };
  const board = surface('board', { routes: ['GET /v1/board/cards'] });
  const listed = entry('notes', { origin: 'in-tree', version: notes.manifest.version });
  const actual = compiledAccess(listed, [notes, board, other], client);
  expect(actual?.client).toBe(client);
  expect([...(actual?.routes ?? [])]).toEqual(['GET /v1/notes/list', 'GET /v1/board/cards']);
  expect([...(actual?.events.keys() ?? [])]).toEqual(['notes.tick']);
  expect([...(actual?.sockets ?? [])]).toEqual([]);
  expect(compiledAccess(listed, [notes, other], client)).toBeUndefined();
});

test('an unknown version, unknown id, parked plugin or added plugin cannot obtain compiled authority', () => {
  const own = surface('notes');
  for (const listed of [
    entry('notes', { origin: 'in-tree', version: 'unrecognized' }),
    entry('unknown', { origin: 'in-tree', version: own.manifest.version }),
    entry('notes', { origin: 'in-tree', version: own.manifest.version, state: 'parked' }),
    entry('notes', { origin: 'added', version: own.manifest.version }),
  ])
    expect(compiledAccess(listed, [own], client)).toBeUndefined();
});
