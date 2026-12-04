/**
 * The per-ferret board is a COMPRESSED read once it is big (BREACH audit: docs/relay-protocol.md §14): the real dispatcher,
 * the manifest's own route descriptors and the real handlers, so a board of 8 KiB or more leaves as gzip, a small one and a
 * caller that did not ask leave plain, the one-item read is never compressed, and the compressed list never carries what an
 * input card says about its target (a secret's name, its length, where it came from).
 */
import { describe, expect, it } from 'bun:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import {
  type ApiRequest,
  type ApiResponse,
  type PluginId,
  type RouteHandler,
  headersFrom,
} from '@ferretry/kernel/contract';
import { Dispatcher, type MountedRoute } from '@ferretry/kernel/host';
import { owner, testArrival } from '@ferretry/kernel/testing';
import { agendaListSnapshot, INPUT_LIST_SUBJECT, INPUT_LIST_WHY } from '../../../../contract/index.ts';
import type { RaiseAgendaRequest } from '../../../../daemon/lib/agenda/index.ts';
import { agendaRoutes } from '../../../../daemon/lib/routes/agenda.ts';
import manifest from '../../../../manifest.ts';
import { projectionSnapshot } from '../fixtures/agenda-projection.ts';
import { agendaService, NO_HELD_REPLIES } from './support.ts';

const SECRET_NAME = 'PROD_DB_PASSWORD';
const PASTE_WORDS = `Allow pasting sealed:vercel (40 characters from /home/owner/.env) into the secret ${SECRET_NAME}, replacing its value. You type nothing.`;
const REQUEST = 'a'.repeat(32);
const PATH = '/v1/ferrets/s1/agenda';

const ordinary = (index: number, context = 'The work waits on this answer. '.repeat(40)) => ({
  title: `Release unblock ${String(index)}`,
  subject: `which base branch for release ${String(index)}?`,
  context,
  why: 'the ticket names two',
  premise: 'A ferret needs the owner.',
  howToResolve: 'name the branch to target',
  source: 'agent-raised',
  sourceRef: null,
  ask: { kind: 'multiple-choice', options: [{ label: 'main' }, { label: 'develop' }] },
});

const pasteCard = {
  title: 'Wants to paste a secure copy',
  subject: PASTE_WORDS,
  why: PASTE_WORDS,
  context: 'The agent says: please paste it',
  howToResolve: 'Open the input and allow it.',
  source: 'question',
  sourceRef: REQUEST,
  kind: 'input',
  input: { requestId: REQUEST },
};

const gzipper = { gzip: async (text: string) => new Uint8Array(gzipSync(text)) };

function world() {
  const agenda = agendaService();
  const handlers = agendaRoutes(agenda, NO_HELD_REPLIES, { enrolledDevices: async () => 0 });
  const mounted: MountedRoute[] = (manifest.actions?.routes ?? [])
    .filter(route => handlers[route.key] !== undefined)
    .map(route => ({
      ...route,
      owner: { plugin: 'asks' as PluginId, title: 'Asks', serving: () => ({ kind: 'serving' as const }) },
      handle: handlers[route.key] as RouteHandler,
    }));
  const dispatcher = new Dispatcher(
    {
      admission: () => new StandInAdmission(() => ownerStanding('cli')),
      outputGuard: () => undefined,
      version: '5.0.0',
      compressor: gzipper,
    },
    { routes: mounted, sockets: [], memberRoutes: [] },
  );
  const read = async (path: string, encoding: string | null = 'gzip'): Promise<ApiResponse> => {
    const request: ApiRequest = {
      method: 'GET',
      path,
      query: new Map(),
      headers: headersFrom(encoding === null ? {} : { 'accept-encoding': encoding }),
      arrival: testArrival(owner()),
      text: async () => '',
    };
    return await dispatcher.dispatch(request);
  };
  const raise = async (fields: Record<string, unknown>, by: 'agent' | 'daemon') => {
    const raised = await agenda.raise(
      's1',
      fields as unknown as RaiseAgendaRequest,
      by === 'daemon' ? { kind: 'daemon', cause: 'input-request' } : { kind: 'agent', sessionId: 's1', name: null },
    );
    if (!raised.ok) throw new Error(JSON.stringify(raised.error));
  };
  const edit = async (id: string, patch: Record<string, unknown>) => {
    const edited = await agenda.edit('s1', id as never, patch as never, { kind: 'human' });
    if (!edited.ok) throw new Error(JSON.stringify(edited.error));
  };
  return { read, raise, edit };
}

const plainOf = (response: ApiResponse): string =>
  response.gzip === undefined ? response.body : gunzipSync(response.gzip).toString('utf8');

describe('GET /v1/ferrets/:ferretId/agenda is compressed when it is big', () => {
  it('declares the opt-in on exactly the board list, never on the one-item read or the conversation', () => {
    const flagged = (manifest.actions?.routes ?? []).filter(route => route.compress === true).map(route => route.key);
    expect(flagged).toEqual(['GET /v1/ferrets/:ferretId/agenda']);
  });

  it('answers a board of 8 KiB or more as gzip whose bytes are the plain answer', async () => {
    const { read, raise } = world();
    for (let index = 1; index <= 8; index += 1) await raise(ordinary(index), 'agent');
    const asked = await read(PATH);
    expect(asked.status).toBe(200);
    expect(asked.gzip).toBeDefined();
    const plain = await read(PATH, null);
    expect(plain.gzip).toBeUndefined();
    expect(plainOf(asked)).toBe(plain.body);
    expect(plain.body.length).toBeGreaterThan(8 * 1024);
    expect(asked.gzip?.byteLength ?? Infinity).toBeLessThan(plain.body.length / 4);
  });

  it('leaves a small board plain, and a caller that did not ask for gzip plain', async () => {
    const { read, raise } = world();
    await raise({ ...ordinary(1, 'short'), title: 'one' }, 'agent');
    const small = await read(PATH);
    expect(small.status).toBe(200);
    expect(small.body.length).toBeLessThan(8 * 1024);
    expect(small.gzip).toBeUndefined();
  });

  it('carries no word of an input card’s target in the list, and keeps it on the one-item read, which is never compressed', async () => {
    const { read, raise } = world();
    for (let index = 1; index <= 8; index += 1) await raise(ordinary(index), 'agent');
    await raise(pasteCard, 'daemon');
    const listed = await read(PATH);
    expect(listed.gzip).toBeDefined();
    const text = plainOf(listed);
    for (const leaked of [SECRET_NAME, '40 characters', '/home/owner/.env', 'sealed:vercel']) {
      expect(text).not.toContain(leaked);
    }
    const card = (
      JSON.parse(text) as { items: { kind?: string; subject: string; why: string; input?: unknown }[] }
    ).items.find(item => item.kind === 'input');
    expect(card).toMatchObject({ subject: INPUT_LIST_SUBJECT, input: { requestId: REQUEST } });
    const one = await read(`${PATH}/A9`);
    expect(one.status).toBe(200);
    expect(one.gzip).toBeUndefined();
    expect(one.body).toContain(SECRET_NAME);
  });

  it('carries none of an input card’s earlier wording in the list either, though its edit history keeps it', async () => {
    const { read, raise, edit } = world();
    for (let index = 1; index <= 8; index += 1) await raise(ordinary(index), 'agent');
    await raise(pasteCard, 'daemon');
    // The owner rewords the open card: the words it was raised with now sit in revisions[].previous.
    await edit('A9', { subject: 'Reworded paste', why: 'Reworded reason' });
    const listed = plainOf(await read(PATH));
    for (const leaked of [SECRET_NAME, '40 characters', '/home/owner/.env', 'sealed:vercel']) {
      expect(listed).not.toContain(leaked);
    }
    const card = (
      JSON.parse(listed) as { items: { id: string; revisions?: { previous: { subject?: string; why?: string } }[] }[] }
    ).items.find(item => item.id === 'A9');
    expect(card?.revisions?.[0]?.previous).toMatchObject({ subject: INPUT_LIST_SUBJECT, why: INPUT_LIST_WHY });
    const one = await read(`${PATH}/A9`);
    expect(one.gzip).toBeUndefined();
    expect(one.body).toContain(SECRET_NAME);
    expect(one.body).toContain('Reworded paste');
  });

  it('cuts a closed input card’s header title from the list’s words, not from its own', () => {
    const snapshot = projectionSnapshot(1, 1);
    const { title: _title, ...untitled } = snapshot.resolved[0] as (typeof snapshot.resolved)[number] & {
      title?: string;
    };
    const closed = { ...untitled, kind: 'input' as const, subject: PASTE_WORDS, why: PASTE_WORDS };
    const listed = agendaListSnapshot({ ...snapshot, resolved: [closed] }).resolved[0];
    expect(JSON.stringify(listed)).not.toContain(SECRET_NAME);
    expect(listed).toMatchObject({ projection: 'header', subject: INPUT_LIST_SUBJECT });
  });
});
