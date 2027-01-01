/**
 * WHAT AGENDA PROVES IN AN ASK'S WORDS (`:agent`, `@file`): each only from the evidence in hand, on top of the surface the
 * ask sits in, and never over a kind that surface already proves.
 */
import { describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import type { FerretsFileOpen } from '@ferretry/core-ferrets/contract';
import {
  type AgendaFerretReferences,
  type AgendaReferenceFacts,
  agendaReferenceSurface,
  referenceNamesKey,
} from '../../../app/lib/agenda-references.ts';
import type { FerretName } from '../../../app/lib/ferret-names.ts';
import { daemonId } from '../../../app/shell.ts';

const DAEMON = daemonId('d1');
const name = (handle: string, status: string, cwd?: string): FerretName => ({
  callsign: handle,
  handle,
  status,
  ...(cwd === undefined ? {} : { cwd }),
});
const NAMES = new Map<string, FerretName>([
  ['f1', name('aniya', 'working', '/repo')],
  ['f2', name('torrey', 'stopped')],
]);

const client = (listings: Readonly<Record<string, unknown>>) => {
  const calls: Array<Record<string, string> | undefined> = [];
  return {
    calls,
    call: async (_route: string, request?: { query?: Record<string, string> }) => {
      calls.push(request?.query);
      const answer = listings[request?.query?.path ?? ''];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as never;
};

const FILE_OPEN: FerretsFileOpen = { open: () => true };

const facts = (over: Partial<AgendaReferenceFacts> = {}): AgendaReferenceFacts => ({
  daemonId: DAEMON,
  names: NAMES,
  client: client({}),
  fileOpen: undefined,
  onNavigate: () => undefined,
  ...over,
});

const ferretPage = (over: Partial<AgendaFerretReferences> = {}): AgendaFerretReferences => ({
  id: 'f1',
  showFiles: () => undefined,
  ...over,
});

describe('referenceNamesKey', () => {
  test('reads liveness, callsigns and the one ferret’s folder, and nothing else', () => {
    const base = referenceNamesKey(NAMES, 'f1');
    const with1 = (entry: FerretName) => new Map([...NAMES, ['f1', entry]]);
    // working <-> idle moves nothing the proofs read; a ferret finishing, a new callsign or the folder does
    expect(referenceNamesKey(with1(name('aniya', 'idle', '/repo')), 'f1')).toBe(base);
    expect(referenceNamesKey(with1(name('aniya', 'stopped', '/repo')), 'f1')).not.toBe(base);
    expect(referenceNamesKey(with1(name('kim', 'working', '/repo')), 'f1')).not.toBe(base);
    expect(referenceNamesKey(with1(name('aniya', 'working', '/moved')), 'f1')).not.toBe(base);
    expect(referenceNamesKey(new Map([...NAMES, ['f2', name('torrey', 'stopped', '/x')]]), 'f1')).toBe(base);
    expect(referenceNamesKey(NAMES, undefined)).not.toBe(base);
    expect(referenceNamesKey(new Map([['f3', { callsign: 'F3' }]]), 'f3')).toContain('f3');
  });
});

describe('agendaReferenceSurface :agent', () => {
  test('proves a ferret of the list and stamps this daemon', () => {
    const surface = agendaReferenceSurface({}, facts());
    expect(surface.agentReferenceResolver?.({ name: 'aniya' })).toEqual({
      daemonId: DAEMON,
      sessionId: 'f1',
      name: 'aniya',
    });
    expect(surface.agentReferenceResolver?.({ sessionId: 'f2' })).toEqual({
      daemonId: DAEMON,
      sessionId: 'f2',
      name: 'torrey',
    });
    expect(surface.agentReferenceResolver?.({ name: 'nobody' })).toBeNull();
  });

  test('takes a ferret whose state is not known as idle', () => {
    const surface = agendaReferenceSurface({}, facts({ names: new Map([['f3', { callsign: 'F3', handle: 'zed' }]]) }));
    expect(surface.agentReferenceResolver?.({ name: 'zed' })?.sessionId).toBe('f3');
  });

  test('proves nothing before the names are read', () => {
    expect(agendaReferenceSurface({}, facts({ names: new Map() })).agentReferenceResolver).toBeUndefined();
  });

  test('offers navigation, and leaves the surface’s own proof and navigation alone', () => {
    const own = () => ({ daemonId: DAEMON, sessionId: 'x', name: 'own' });
    const navigate = () => undefined;
    const surface = agendaReferenceSurface({ agentReferenceResolver: own, onNavigate: navigate }, facts());
    expect(surface.agentReferenceResolver).toBe(own);
    expect(surface.onNavigate).toBe(navigate);
    expect(typeof agendaReferenceSurface({}, facts()).onNavigate).toBe('function');
  });
});

describe('agendaReferenceSurface, the files an ask shows', () => {
  test('reads them for the ferret whose ask it is, over the chat of another too, through one object', async () => {
    const asked: unknown[] = [];
    const own = {
      call: async (_route: string, request?: unknown) => {
        asked.push(request);
        return { base64: 'AAEC', size: 3 };
      },
    } as never;
    const outer = { media: { read: async () => ({ refused: 'the chat of another ferret' }) } };
    const surface = agendaReferenceSurface(outer, facts({ client: own, ferret: ferretPage() }));
    const answer = await surface.media?.read({ folder: 'media', path: 'bed.png' }, new AbortController().signal);
    expect(answer).toEqual({ bytes: new Uint8Array([0, 1, 2]) });
    expect(asked).toMatchObject([{ params: { ferretId: 'f1' }, query: { path: 'bed.png', scope: 'media' } }]);
    const again = agendaReferenceSurface({}, facts({ client: own, ferret: ferretPage() }));
    expect(again.media).toBe(surface.media as never);
    expect(agendaReferenceSurface({}, facts()).media).toBeUndefined();
  });
});

describe('agendaReferenceSurface @file', () => {
  const listed = { src: { entries: [{ name: 'a.ts', type: 'file' }] } };

  test('proves a listed file of this ferret and opens it in Files, then shows Files', async () => {
    const asked: Array<[string, string]> = [];
    let shown = 0;
    const surface = agendaReferenceSurface(
      {},
      facts({
        client: client(listed),
        fileOpen: { open: (ferret, path) => (asked.push([ferret, path]), true) },
        ferret: ferretPage({ showFiles: () => (shown += 1) }),
      }),
    );
    const proved = await surface.resolveFilePaths?.(['/repo/src/a.ts'], new AbortController().signal);
    surface.onCodeReferenceOpen?.({ path: 'src/a.ts' });
    expect([...(proved ?? [])]).toEqual([['/repo/src/a.ts', 'src/a.ts']]);
    expect(asked).toEqual([['f1', 'src/a.ts']]);
    expect(shown).toBe(1);
  });

  test('hands the line and the range of a reference to the opener, and none for a plain file', () => {
    const asked: unknown[][] = [];
    const surface = agendaReferenceSurface(
      {},
      facts({
        client: client(listed),
        fileOpen: { open: (...args: unknown[]) => (asked.push(args), true) } as never,
        ferret: ferretPage({}),
      }),
    );
    surface.onCodeReferenceOpen?.({ path: 'src/a.ts', line: 4, endLine: 8 });
    surface.onCodeReferenceOpen?.({ path: 'src/a.ts' });
    expect(asked).toEqual([
      ['f1', 'src/a.ts', { line: 4, endLine: 8 }],
      ['f1', 'src/a.ts'],
    ]);
  });

  test('does not show Files when the opener refused the path', () => {
    let shown = 0;
    const surface = agendaReferenceSurface(
      {},
      facts({ fileOpen: { open: () => false }, ferret: ferretPage({ showFiles: () => (shown += 1) }) }),
    );
    surface.onCodeReferenceOpen?.({ path: '../x' });
    expect(shown).toBe(0);
  });

  test('proves nothing without the ferrets.file-open hook, and asks the daemon nothing', () => {
    const asked = client(listed);
    const surface = agendaReferenceSurface({}, facts({ client: asked, ferret: ferretPage() }));
    expect(surface.resolveFilePaths).toBeUndefined();
    expect(surface.onCodeReferenceOpen).toBeUndefined();
    expect((asked as unknown as { calls: unknown[] }).calls).toHaveLength(0);
  });

  test('proves nothing on an ask with no ferret of its own', () => {
    expect(agendaReferenceSurface({}, facts({ fileOpen: FILE_OPEN })).resolveFilePaths).toBeUndefined();
  });

  test('proves nothing when the listing is refused for want of the filesystem grant', async () => {
    const surface = agendaReferenceSurface(
      {},
      facts({
        client: client({ src: new DaemonCallError(403, 'forbidden', 'filesystem is off') }),
        fileOpen: FILE_OPEN,
        ferret: ferretPage(),
      }),
    );
    const proved = await surface.resolveFilePaths?.(['src/a.ts'], new AbortController().signal);
    expect(proved?.size).toBe(0);
  });

  test('makes an absolute path relative only to the ferret’s own folder', async () => {
    const asked = client({ '': { entries: [{ name: 'a.ts', type: 'file' }] } });
    const surface = agendaReferenceSurface(
      {},
      facts({ client: asked, fileOpen: FILE_OPEN, ferret: ferretPage({ id: 'f2' }) }),
    );
    const proved = await surface.resolveFilePaths?.(['/repo/a.ts'], new AbortController().signal);
    expect(proved?.size).toBe(0);
    expect((asked as unknown as { calls: unknown[] }).calls).toHaveLength(0);
  });

  test('leaves a surface that already proves files as it is', () => {
    const own = async () => new Map<string, string>();
    const surface = agendaReferenceSurface(
      { resolveFilePaths: own },
      facts({ fileOpen: FILE_OPEN, ferret: ferretPage() }),
    );
    expect(surface.resolveFilePaths).toBe(own);
  });
});
