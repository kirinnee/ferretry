/**
 * THE CHAT'S REFERENCE SURFACE: what it proves and what it opens. `:agent` is proved from this daemon's fleet and stamped
 * with THIS daemon; `@file` is proved by Ferrets' folder listing and opens only through Ferrets' `ferrets.file-open`. Each
 * is drawn by the real `Markdown`, so a link that appears proves the whole chain and a reference left as text proves the
 * proof-before-link rule held.
 */
import { afterEach, describe, test } from 'bun:test';
import {
  DaemonCallError,
  Markdown,
  createReferenceAnswers,
  type ReferenceProof,
  type ReferenceProofView,
  type ReferenceProofs,
  referenceProofProps,
  ScreenHrefProvider,
} from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, render as renderTree } from '@ferretry/app/testing';
import type { FerretsFileOpen } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { type ChatFleet, chatFleetOf } from '../../../../app/chat/chat-fleet.ts';
import { chatFileProof, chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { FyRenderBlock } from '../../../../app/render/fy-render-block.tsx';

ensureDom();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const FLEET: ChatFleet = chatFleetOf([
  { id: 'f1', name: 'aniya', state: 'working', folder: '/repo' },
  { id: 'f2', name: 'torrey', state: 'idle', folder: '/other' },
]) as ChatFleet;

/** A client that answers the folder listings it is given and records every call. */
const client = (listings: Readonly<Record<string, unknown>>) => {
  const calls: Array<{ route: string; query: Record<string, string> | undefined }> = [];
  return {
    calls,
    call: async (route: string, request?: { query?: Record<string, string> }) => {
      calls.push({ route, query: request?.query });
      const answer = listings[request?.query?.path ?? ''];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as never;
};

const draw = async (text: string, surface: ReturnType<typeof chatReferenceSurface>): Promise<Mounted> => {
  const href = (daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
    `/${daemon}/${plugin}/${screen}?ferret=${params.ferret ?? ''}`;
  const mounted = await mount(
    <ScreenHrefProvider href={href}>
      <Markdown {...surface} text={text} />
    </ScreenHrefProvider>,
  );
  await interact(async () => {
    for (let spin = 0; spin < 5; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return mounted;
};

const anchors = (mounted: Mounted): HTMLAnchorElement[] => [...mounted.container.querySelectorAll('a')];

/** A project list as a proof: `ferretry` is live (`old-name` is its old handle), `shelved` is archived; `state.gone` removes them all. */
const projectView = (state: { gone: boolean }): ReferenceProofView => ({
  prove: key => {
    if (state.gone) return undefined;
    const written = key.toLowerCase();
    if (written === 'ferretry' || written === 'old-name') return { key: 'ferretry', state: 'open' };
    if (written === 'shelved') return { key: 'shelved', state: 'archived' };
    return undefined;
  },
  href: key =>
    state.gone ? undefined : `/d/d1/projects/${key.toLowerCase() === 'shelved' ? 'id-shelved' : 'id-ferretry'}`,
  open: () => undefined,
});
/** The same project list as the chat gets it now: one machine-wide proof through the shared layer (the `+project` hook), not a separate option. */
const projectProofs = (state: { gone: boolean }, navigated: string[]): ReferenceProofs => {
  const view = projectView(state);
  const proof: ReferenceProof = {
    scope: 'machine',
    subscribe: () => () => undefined,
    watch: () => () => undefined,
    prove: key => view.prove(key),
    href: key => view.href(key),
    open: () => undefined,
  };
  const set = { project: proof };
  return {
    props: referenceProofProps({
      daemonId: 'd1',
      ferret: 'f1',
      proofs: set,
      onNavigate: to => void navigated.push(to),
    }),
    answers: createReferenceAnswers(set, 'f1'),
  };
};
const PROJECT_TEXT = 'see +ferretry, +old-name, +shelved, +ghost, `+ferretry`, `+shelved` and C++ a++b +++ +1';

describe('chatReferenceSurface +project (the Markdown reader)', () => {
  const surfaceOf = (state: { gone: boolean }, navigated: string[]) =>
    chatReferenceSurface({
      daemonId: 'd1',
      ferretId: 'f1',
      fleet: FLEET,
      onNavigate: to => void navigated.push(to),
      proofs: projectProofs(state, navigated),
    });

  test('should link a live project, its old handle, an archived one (saying so) and one in code, and nothing else', async () => {
    // Arrange
    const surface = surfaceOf({ gone: false }, []);

    // Act
    view = await draw(PROJECT_TEXT, surface);

    // Assert
    const links = anchors(view);
    should(links.map(link => link.textContent)).deepEqual([
      '+ferretry',
      '+old-name',
      '+shelved',
      '+ferretry',
      '+shelved',
    ]);
    should(links.map(link => link.getAttribute('href'))).deepEqual([
      '/d/d1/projects/id-ferretry',
      '/d/d1/projects/id-ferretry',
      '/d/d1/projects/id-shelved',
      '/d/d1/projects/id-ferretry',
      '/d/d1/projects/id-shelved',
    ]);
    should(links.map(link => link.hasAttribute('data-fy-reference-archived'))).deepEqual([
      false,
      false,
      true,
      false,
      true,
    ]);
    should(view.container.textContent).containEql('+ghost');
    should(view.container.textContent).containEql('C++ a++b +++ +1');
  });

  test('should open the project on a click, and open nothing once the project is gone', async () => {
    // Arrange
    const state = { gone: false };
    const navigated: string[] = [];
    view = await draw('see +ferretry', surfaceOf(state, navigated));
    const link = anchors(view)[0] as HTMLAnchorElement;

    // Act
    await interact(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
    state.gone = true;
    await interact(() => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));

    // Assert
    should(navigated).deepEqual(['/d/d1/projects/id-ferretry']);
  });

  test('should leave every +handle as text when no project proof is given', async () => {
    view = await draw('see +ferretry', chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet: FLEET }));
    should(anchors(view).length).equal(0);
  });
});

describe('chatReferenceSurface :agent', () => {
  test('should link a ferret of this daemon fleet and stamp this daemon on the answer', async () => {
    // Arrange
    const surface = chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet: FLEET, onNavigate: () => undefined });

    // Act
    const answered = surface.agentReferenceResolver?.({ name: 'torrey' });
    view = await draw('ask :torrey', surface);

    // Assert
    should(answered).deepEqual({ daemonId: 'd1', sessionId: 'f2', name: 'torrey' });
    should(anchors(view).map(anchor => anchor.getAttribute('href'))).deepEqual(['/d1/conversation/chat?ferret=f2']);
  });

  test('should leave a name the fleet does not hold, and an unread fleet, as prose', async () => {
    // Arrange
    const read = chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet: FLEET, onNavigate: () => undefined });
    const unread = chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', onNavigate: () => undefined });

    // Act
    view = await draw('ask :nobody', read);

    // Assert
    should(read.agentReferenceResolver?.({ name: 'nobody' })).be.null();
    should(anchors(view).length).equal(0);
    should(unread.agentReferenceResolver).be.undefined();
  });
});

describe('chatReferenceSurface @file', () => {
  const opened: Array<[string, string]> = [];
  const fileOpen: FerretsFileOpen = {
    open: (ferret, path) => {
      opened.push([ferret, path]);
      return true;
    },
  };

  afterEach(() => {
    opened.length = 0;
  });

  test('should link a file the folder lists and open it in Files for this ferret, then show Files', async () => {
    // Arrange
    let shown = 0;
    const surface = chatReferenceSurface({
      daemonId: 'd1',
      ferretId: 'f1',
      fleet: FLEET,
      client: client({ src: { entries: [{ name: 'a.ts', type: 'file' }] } }),
      fileOpen,
      showFiles: () => {
        shown += 1;
      },
    });
    view = await draw('see @/repo/src/a.ts:3', surface);

    // Act
    await interact(() => anchors(view as Mounted)[0]?.click());

    // Assert
    should(opened).deepEqual([['f1', 'src/a.ts']]);
    should(shown).equal(1);
  });

  test('should use the file proof it is handed as it is, and build none without a client and an opener', () => {
    // Arrange
    const own = chatFileProof({ ferretId: 'f1', client: client({}), fileOpen, cwd: '/repo' });
    const rebuilt = (fleet: ChatFleet | undefined) =>
      chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet, client: client({}), files: own });

    // Act
    const first = rebuilt(FLEET);
    const second = rebuilt(chatFleetOf([{ id: 'f1', name: 'aniya', state: 'idle', folder: '/repo' }]));

    // Assert — the surface is rebuilt, the proof the readers key their listings on is the one it was handed
    should(first).not.equal(second);
    should(first.resolveFilePaths).equal(own?.resolveFilePaths);
    should(second.onCodeReferenceOpen).equal(own?.onCodeReferenceOpen);
    should(chatFileProof({ ferretId: 'f1', client: undefined, fileOpen, cwd: undefined })).be.undefined();
    should(chatFileProof({ ferretId: 'f1', client: client({}), fileOpen: undefined, cwd: undefined })).be.undefined();
  });

  test('should leave the path as prose with no ferrets.file-open hook, and ask the daemon nothing', async () => {
    // Arrange
    const asked = client({ src: { entries: [{ name: 'a.ts', type: 'file' }] } });
    const surface = chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet: FLEET, client: asked });

    // Act
    view = await draw('see @src/a.ts', surface);

    // Assert
    should(surface.resolveFilePaths).be.undefined();
    should(surface.onCodeReferenceOpen).be.undefined();
    should(anchors(view).length).equal(0);
    should((asked as unknown as { calls: unknown[] }).calls.length).equal(0);
  });

  test('should leave the path as prose when the listing is refused for want of the filesystem grant', async () => {
    // Arrange
    const refused = client({ src: new DaemonCallError(403, 'forbidden', 'the filesystem grant is off') });
    const surface = chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet: FLEET, client: refused, fileOpen });

    // Act
    view = await draw('see @src/a.ts', surface);

    // Assert
    should(anchors(view).length).equal(0);
    should(opened).deepEqual([]);
  });

  test('should not prove a denied, ignored or escaping entry', async () => {
    // Arrange
    const surface = chatReferenceSurface({
      daemonId: 'd1',
      ferretId: 'f1',
      fleet: FLEET,
      client: client({
        '': {
          entries: [
            { name: 'a.ts', type: 'file', denied: true },
            { name: 'b.ts', type: 'file', ignored: true },
            { name: 'c.ts', type: 'file', escapes: true },
          ],
        },
      }),
      fileOpen,
    });

    // Act
    view = await draw('see @a.ts and @b.ts and @c.ts', surface);

    // Assert
    should(anchors(view).length).equal(0);
  });

  test('should show Files only when the opener accepted the path', async () => {
    // Arrange
    let shown = 0;
    const refusing: FerretsFileOpen = { open: () => false };
    const surface = chatReferenceSurface({
      daemonId: 'd1',
      ferretId: 'f1',
      fleet: FLEET,
      client: client({ '': { entries: [{ name: 'a.ts', type: 'file' }] } }),
      fileOpen: refusing,
      showFiles: () => {
        shown += 1;
      },
    });
    view = await draw('see @a.ts', surface);

    // Act
    await interact(() => anchors(view as Mounted)[0]?.click());

    // Assert
    should(shown).equal(0);
  });
});

describe('chatReferenceSurface media read', () => {
  const FENCE = '`'.repeat(3);
  const mediaFence = [
    `${FENCE}fy-render`,
    'type: image',
    'alt: A chart',
    'src: @/repo/docs/chart.png',
    '---',
    FENCE,
  ].join('\n');
  // The door the hypermedia reader opens with a fence's body: a node the reader marked, the surface's `fences` drawing it.
  const mediaNode = {
    children: [
      {
        type: 'element',
        tagName: 'code',
        properties: { 'data-fy-render-fence': 'true' },
        children: [{ type: 'text', value: `${mediaFence.split('\n').slice(1, -1).join('\n')}\n` }],
      },
    ],
  };
  const readerOf = (surface: ReturnType<typeof chatReferenceSurface>) =>
    renderTree(<>{surface.fences?.draw({ node: mediaNode, onTaskOpen: undefined })}</>).root.findAllByType(
      FyRenderBlock,
    )[0]?.props.readWorkspaceMedia as ((path: string, signal: AbortSignal) => Promise<unknown>) | undefined;

  test('should read a media block file through this ferret, relative to its folder', async () => {
    // Arrange
    const asked = client({});
    const calls = (asked as unknown as { calls: Array<{ route: string; query: Record<string, string> | undefined }> })
      .calls;
    const surface = chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', fleet: FLEET, client: asked });

    // Act
    const answer = await readerOf(surface)?.('/repo/docs/chart.png', new AbortController().signal);

    // Assert
    should(answer).deepEqual({ ok: false, reason: 'unavailable' });
    // The drawn block reads it too, on mount: every read is this ferret's, of the folder-relative path, nothing else.
    should(calls.length).be.aboveOrEqual(1);
    for (const call of calls)
      should(call).deepEqual({
        route: 'GET /v1/ferrets/:ferretId/fs/file',
        query: { path: 'docs/chart.png', format: 'base64' },
      });
  });

  test('should hand a media block no reader without a client', () => {
    // Act
    const reader = readerOf(chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1' }));

    // Assert
    should(reader).be.undefined();
  });
});

describe('chatReferenceSurface @file with lines', () => {
  const listed = { src: { entries: [{ name: 'a.ts', type: 'file' }] } };

  test('should hand the line and the range to ferrets.file-open, and no third argument for a plain file', async () => {
    // Arrange
    const asked: unknown[][] = [];
    const fileOpen: FerretsFileOpen = { open: (...args: unknown[]) => (asked.push(args), true) } as FerretsFileOpen;
    const surface = chatReferenceSurface({
      daemonId: 'd1',
      ferretId: 'f1',
      fleet: FLEET,
      client: client(listed),
      fileOpen,
    });
    view = await draw('see @/repo/src/a.ts:3 and @/repo/src/a.ts:5-9 and @/repo/src/a.ts', surface);

    // Act
    await interact(async () => {
      for (const anchor of anchors(view as Mounted)) anchor.click();
    });

    // Assert
    should(asked).deepEqual([
      ['f1', 'src/a.ts', { line: 3 }],
      ['f1', 'src/a.ts', { line: 5, endLine: 9 }],
      ['f1', 'src/a.ts'],
    ]);
  });
});

describe('the files a text shows', () => {
  test('are read from this ferret, and those of another ferret’s words from that one, by one reader each', async () => {
    const asked: unknown[] = [];
    const machine = {
      call: async (_route: string, request: { params: { ferretId: string }; query: { path: string } }) => {
        asked.push([request.params.ferretId, request.query.path]);
        return { base64: btoa('x') };
      },
    } as never;
    const surface = () => chatReferenceSurface({ daemonId: 'd1', ferretId: 'f1', client: machine, fleet: FLEET });
    const signal = new AbortController().signal;
    await surface().media?.read({ folder: 'workspace', path: '/repo/out/after.png' }, signal);
    await surface().mediaOf?.('f2').read({ folder: 'workspace', path: '/other/out/after.png' }, signal);
    should(asked).deepEqual([
      ['f1', 'out/after.png'],
      ['f2', 'out/after.png'],
    ]);
    should(surface().media).equal(surface().media);
    should(surface().mediaOf?.('f2')).equal(surface().mediaOf?.('f2'));
  });
});
