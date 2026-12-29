/** WHAT A TOPIC'S WORDS LINK TO beside the chat of another ferret: the terminals of the topic's own lead, never the ones of the chat around it. */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  Markdown,
  type ReferenceProof,
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  useReferenceSurface,
} from '@ferretry/app';
import { ensureDom, interact, type Mounted, ShellContext } from '@ferretry/app/testing';
import { TopicReferences } from '../../../app/features/topic-references.tsx';
import { goTo, here, mountShell } from '../../support/app/topic-mount.tsx';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  // A pressed terminal goes to its ferret's chat and waits there for a workspace. No row has one: leaving that address ends the wait, or it
  // would go on into whatever test runs next.
  goTo('/');
});

/** The chat of xena, around the topic: every file and every terminal is hers. */
const XENAS = {
  resolveFilePaths: async (paths: readonly string[]) => new Map(paths.map(path => [path, path])),
  onCodeReferenceOpen: () => undefined,
  surfaceReferenceResolver: ({ key }: { readonly key: string }) => ({
    state: 'open',
    daemonId: 'd1',
    sessionId: 'f-xena',
    surface: 'terminal',
    key,
  }),
  onSurfaceOpen: () => undefined,
} as unknown as ReferenceSurface;

function Words() {
  return <Markdown text="see @src/boats.ts in %terminal:dev and %terminal:shop" {...useReferenceSurface()} />;
}

const linksOf = async (lead: string | undefined): Promise<readonly HTMLElement[]> => {
  // The terminals as their owner proves them: `dev` is yara's.
  const terminals: ReferenceProof = {
    scope: 'ferret',
    subscribe: () => () => undefined,
    watch: () => () => undefined,
    prove: (key, { ferret }) => (key === 'dev' && ferret === 'f-yara' ? { key, state: 'open' } : undefined),
    open: () => undefined,
  };
  const runtime = {
    subscribe: () => () => undefined,
    appHook: (_daemon: string, name: string) =>
      name === 'conversation.reference-proof.terminal' ? terminals : undefined,
  };
  mounted = await mountShell(
    <ShellContext.Provider value={{ runtime, views: { screens: new Map() } } as never}>
      <ReferenceSurfaceProvider surface={XENAS}>
        <TopicReferences client={undefined} daemon="d1" lead={lead}>
          <Words />
        </TopicReferences>
      </ReferenceSurfaceProvider>
    </ShellContext.Provider>,
  );
  return [...(mounted.container as HTMLElement).querySelectorAll<HTMLElement>('a')];
};

describe('TopicReferences beside the chat of another ferret', () => {
  it('proves a terminal at the lead of the topic, and none of the chat around it', async () => {
    goTo('/d/d1/ferrets/f-xena/chat');
    const links = await linksOf('f-yara');
    expect(links.map(link => link.querySelector('[data-reference-unsaid]')?.textContent)).toEqual(['%terminal:']);
    expect(links[0]?.textContent).toBe('%terminal:dev');
    await interact(() => links[0]?.click());
    // A terminal is shown beside its own ferret's chat, so the press goes there first.
    expect(here()).toBe('/d/d1/ferrets/f-yara/chat');
  });

  it('of a topic nobody leads, proves neither a file nor a terminal', async () => {
    expect(await linksOf(undefined)).toEqual([]);
  });
});
