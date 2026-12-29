/**
 * THE READERS FERRETS LENDS (`ferrets.text-reader`) to a page with none of its own: `:zelda` is proved against the machine's ferrets, `@file` only
 * in the folder of the ferret whose words they are, and a press goes where the chat's own goes.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  Markdown,
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  ScreenHrefProvider,
  useReferenceSurface,
} from '@ferretry/app';
import { RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { createTextReader } from '../../../../app/features/references/text-reader.tsx';
import type { FerretsClient } from '../../../../app/lib/client.ts';
import { FERRETS_TEXT_READER_HOOK, isFerretsTextReader } from '../../../../contract/index.ts';
import { interact, mount } from '../support/dom.ts';

const FERRETS = [{ id: 'f-zelda', name: 'zelda', state: 'idle', folder: '/work/harbour' }];
/** A machine with one ferret, whose folder holds one file. */
const machine = () => {
  const calls: string[] = [];
  const client = {
    call: (async (route: string, init?: { readonly params?: Record<string, string> }) => {
      calls.push(`${route} ${init?.params?.ferretId ?? ''}`.trim());
      if (route === 'GET /v1/ferrets') return { ferrets: FERRETS };
      return { path: 'src', entries: [{ name: 'boats.ts', type: 'file' }] };
    }) as FerretsClient['call'],
  } as FerretsClient;
  return { client, calls };
};

let view: Awaited<ReturnType<typeof mount>> | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  // A pressed file goes to its ferret's chat and waits there for a workspace. No row has one: leaving that address ends the wait, or it
  // would go on into whatever test runs next.
  window.history.replaceState(null, '', '/');
});
function Words({ text }: { readonly text: string }) {
  return <Markdown text={text} {...useReferenceSurface()} />;
}
const draw = async (text: string, ferret?: string, around?: ReferenceSurface) => {
  const { client, calls } = machine();
  const lent = createTextReader(client, 'd1').render({ ferret, children: <Words text={text} /> }) as ReactNode;
  view = await mount(
    <RouterProvider>
      <ScreenHrefProvider href={(daemon, _plugin, screen, params) => `/d/${daemon}/${screen}/${params?.ferret ?? ''}`}>
        {around === undefined ? lent : <ReferenceSurfaceProvider surface={around}>{lent}</ReferenceSurfaceProvider>}
      </ScreenHrefProvider>
    </RouterProvider>,
  );
  return { root: view.container as HTMLElement, calls };
};
const links = (root: HTMLElement): (string | null)[] => [...root.querySelectorAll('a')].map(link => link.textContent);

describe('ferrets.text-reader', () => {
  it('is a provided hook with the shape a caller checks', () => {
    expect(FERRETS_TEXT_READER_HOOK).toBe('ferrets.text-reader');
    expect(isFerretsTextReader(createTextReader(machine().client, 'd1'))).toBe(true);
    expect(isFerretsTextReader({})).toBe(false);
    expect(isFerretsTextReader(undefined)).toBe(false);
  });

  it('a name this machine knows is a link, one it does not know stays a word, and a text with no name reads nothing', async () => {
    const { root } = await draw('ask :zelda, not :nobody');
    await settleUntil(() => links(root).length > 0, 'the ferret to be proved', interact);
    expect(links(root)).toEqual([':zelda']);
    await view?.unmount();
    const plain = await draw('the boats are in');
    expect(plain.calls).toEqual([]);
  });

  it('a file is proved in the folder of the ferret whose words they are', async () => {
    const { root, calls } = await draw('see @src/boats.ts, not @src/gone.ts', 'f-zelda');
    await settleUntil(() => links(root).length > 0, 'the file to be proved', interact);
    expect(links(root)).toEqual(['@src/boats.ts']);
    expect(calls.filter(call => call.endsWith('f-zelda')).length).toBeGreaterThan(0);
    await interact(() => root.querySelector('a')?.click());
    expect(window.location.pathname).toBe('/d/d1/ferrets/f-zelda/chat');
  });

  it('a file of a text that is no ferret’s stays a word: there is no folder to prove it in', async () => {
    const { root } = await draw('ask :zelda about @src/boats.ts');
    await settleUntil(() => links(root).length > 0, 'the ferret to be proved', interact);
    expect(links(root)).toEqual([':zelda']);
  });

  it('beside the chat of another ferret, a file and a terminal are proved at the ferret whose words they are, or not at all', async () => {
    const opened: string[] = [];
    // The chat of xena: every file and every terminal named in it is hers.
    const xena = {
      resolveFilePaths: async (paths: readonly string[]) => new Map(paths.map(path => [path, path])),
      onCodeReferenceOpen: ({ path }: { readonly path: string }) => void opened.push(path),
      surfaceReferenceResolver: ({ key }: { readonly key: string }) => ({
        state: 'open',
        daemonId: 'd1',
        sessionId: 'f-xena',
        surface: 'terminal',
        key,
      }),
      onSurfaceOpen: ({ key }: { readonly key: string }) => void opened.push(key),
    } as unknown as ReferenceSurface;
    const words = ':zelda wrote @src/boats.ts and @src/gone.ts in %terminal:dev';
    const own = await draw(words, 'f-zelda', xena);
    await settleUntil(() => links(own.root).length > 1, 'the ferret and the file to be proved', interact);
    // Only what zelda has: its file, not the one only xena would have, and no terminal of xena's.
    expect(links(own.root)).toEqual([':zelda', '@src/boats.ts']);
    await interact(() => own.root.querySelectorAll('a')[1]?.click());
    expect(opened).toEqual([]);
    await view?.unmount();
    const nobodys = await draw(words, undefined, xena);
    await settleUntil(() => links(nobodys.root).length > 0, 'the ferret to be proved', interact);
    expect(links(nobodys.root)).toEqual([':zelda']);
  });
});
