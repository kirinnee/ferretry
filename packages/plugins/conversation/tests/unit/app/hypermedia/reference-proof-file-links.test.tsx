/**
 * THE `@file` LINKS OF A FILE DO NOT VANISH WHILE ITS RELATIVE LINKS ARE LOOKED UP. A file's text asks the folder listing about its
 * `@file` names at once; the reading of its relative links (`file-link.ts`) arrives a moment later and adds names to ask about, so a
 * second listing starts. Until that one answers, the first listing's proof still stands for the same text, and a different text
 * starts from nothing.
 */
import { describe, expect, it } from 'bun:test';
import { type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { useState } from 'react';
import * as fileLinks from '../../../../app/hypermedia/file-link.ts';
import { ReferenceProofProvider, useReferenceProof } from '../../../../app/hypermedia/reference-proof.tsx';
import { inShell } from './surface-fixture.tsx';

const TEXT = 'Start with @src/api.ts, then [other](./other.md).';

interface Held {
  readonly asked: (readonly string[])[];
  readonly release: () => void;
}

/** A surface whose FIRST listing answers at once and whose later ones wait until `release`. */
const slowSecondListing = (): { surface: ReferenceSurface; held: Held } => {
  const asked: (readonly string[])[] = [];
  const waiting: (() => void)[] = [];
  const surface: ReferenceSurface = {
    resolveFilePaths: async candidates => {
      asked.push(candidates);
      const answer = new Map(candidates.map(path => [path, path] as const));
      if (asked.length > 1) await new Promise<void>(resolve => waiting.push(resolve));
      return answer;
    },
    onCodeReferenceOpen: () => undefined,
  };
  const release = (): void => {
    for (const resolve of waiting.splice(0)) resolve();
  };
  return { surface, held: { asked, release } };
};

function Probe() {
  const proof = useReferenceProof();
  return (
    <p
      data-api={proof?.resolvers.file?.('src/api.ts') ?? ''}
      data-other={proof?.fileLink?.('./other.md').kind ?? 'none'}
    />
  );
}

let readingArrives: () => void = () => undefined;
let changeText: (text: string) => void = () => undefined;

function Page({ first }: { readonly first: string }) {
  const [reading, setReading] = useState<typeof fileLinks | null>(null);
  const [text, setText] = useState(first);
  readingArrives = () => setReading(fileLinks);
  changeText = setText;
  return (
    <ReferenceProofProvider fileBase="docs/index.md" fileLinks={reading} text={text}>
      <Probe />
    </ReferenceProofProvider>
  );
}

const settle = async () =>
  await interact(async () => {
    for (let spin = 0; spin < 8; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });

const drawn = (container: HTMLElement) => {
  const probe = container.querySelector('p') as HTMLElement;
  return { api: probe.dataset.api, other: probe.dataset.other };
};

describe('the proof of a file’s text while the reading of its links arrives', () => {
  it('keeps an `@file` proved by the first listing while the second listing is on its way, then proves the relative link', async () => {
    const { surface, held } = slowSecondListing();
    const view = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={surface}>
          <Page first={TEXT} />
        </ReferenceSurfaceProvider>,
      ) as never,
    );
    await settle();
    expect(held.asked).toEqual([['src/api.ts']]);
    expect(drawn(view.container)).toEqual({ api: 'src/api.ts', other: 'none' });

    await interact(() => readingArrives());
    await settle();
    // The second listing now also asks about the relative link, and has not answered.
    expect(held.asked).toEqual([['src/api.ts'], ['src/api.ts', 'docs/other.md']]);
    expect(drawn(view.container)).toEqual({ api: 'src/api.ts', other: 'text' });

    await interact(() => held.release());
    await settle();
    expect(drawn(view.container)).toEqual({ api: 'src/api.ts', other: 'open' });
    await view.unmount();
  });

  it('does not keep an answer for another text', async () => {
    const { surface, held } = slowSecondListing();
    const view = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={surface}>
          <Page first={TEXT} />
        </ReferenceSurfaceProvider>,
      ) as never,
    );
    await settle();
    expect(drawn(view.container).api).toBe('src/api.ts');
    await interact(() => changeText('Now @src/api.ts and @src/b.ts.'));
    await settle();
    // The new text's own listing is the one that waits: until it answers, nothing of the old text is proved.
    expect(held.asked.at(-1)).toEqual(['src/api.ts', 'src/b.ts']);
    expect(drawn(view.container).api).toBe('');
    await interact(() => held.release());
    await settle();
    expect(drawn(view.container).api).toBe('src/api.ts');
    await view.unmount();
  });
});
