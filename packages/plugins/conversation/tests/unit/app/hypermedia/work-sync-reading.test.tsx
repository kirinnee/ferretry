/**
 * A WORK TEXT READ IN THE RENDER THAT DRAWS IT (`work-sync-reading.ts`): at most `WORK_SYNC_PARSE_BYTES` is parsed on the page's
 * own thread with the same parser as the worker, by text, once; there is no worker, no stand-in and no stage for it. A longer one
 * is still the worker's, with a stand-in that keeps a long text's height. The chat never asks.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, must } from '@ferretry/app/testing';
import { createDurianReader, idPrefixOf, type WorkerLike } from '../../../../app/hypermedia/durian-reader.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import {
  WORK_PENDING_MIN_HEIGHT,
  WORK_SYNC_PARSE_BYTES,
  readsOnThisThread,
} from '../../../../app/hypermedia/limits.ts';
import { readWorkText } from '../../../../app/hypermedia/work-sync-reading.ts';
import { withDurianReader } from '../../../support/durian-reader.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const pad = (bytes: number, prefix = 'word '): string =>
  prefix.repeat(Math.ceil(bytes / prefix.length)).slice(0, bytes);

describe('the bound', () => {
  it('is 32 KiB of UTF-8 bytes: the bound itself is read here, one byte more is the worker’s', () => {
    expect(WORK_SYNC_PARSE_BYTES).toBe(32_768);
    expect(readsOnThisThread(pad(WORK_SYNC_PARSE_BYTES))).toBe(true);
    expect(readsOnThisThread(pad(WORK_SYNC_PARSE_BYTES + 1))).toBe(false);
    // Counted in bytes, not characters: 11,000 three-byte characters are 33,000 bytes.
    expect(readsOnThisThread('€'.repeat(11_000))).toBe(false);
    expect(readsOnThisThread('€'.repeat(10_000))).toBe(true);
  });
});

describe('readWorkText', () => {
  it('reads a small text into a document, with the text it was read from and the prefix of that text', () => {
    const reading = must(readWorkText('# Title\n\nSome **bold** words.'), 'a reading');
    expect(reading.kind).toBe('rich');
    if (reading.kind !== 'rich') throw new Error('not read');
    expect(reading.source).toBe('# Title\n\nSome **bold** words.');
    expect(reading.prefix).toBe(idPrefixOf(reading.source));
    expect(reading.read.doc.blocks.length).toBeGreaterThan(0);
  });

  it('keeps a reading by its text: asked again, it is the same reading and is not parsed again', () => {
    let parses = 0;
    const counting = (
      ...args: Parameters<typeof import('../../../../app/hypermedia/parse-message.ts').readMessage>
    ) => {
      parses++;
      return { doc: { blocks: [] } as never, drawable: new Map(), args };
    };
    const first = readWorkText('counted once', counting as never);
    const second = readWorkText('counted once', counting as never);
    expect(second).toBe(first);
    expect(parses).toBe(1);
  });

  it('is nothing for a text over the bound: the worker has it', () => {
    expect(readWorkText(pad(WORK_SYNC_PARSE_BYTES + 1))).toBeUndefined();
  });

  it('says "show the text" when the parser refuses it, and "failed" when it throws, as the worker would', () => {
    expect(readWorkText('refused text', () => null)).toEqual({ kind: 'plain', reason: 'text' });
    expect(
      readWorkText('throwing text', () => {
        throw new Error('boom');
      }),
    ).toEqual({ kind: 'plain', reason: 'failed' });
    // A text the real reader refuses (it is over the pre-parse limits) is plain text, not an error.
    expect(readWorkText('['.repeat(20_000))).toEqual({ kind: 'plain', reason: 'text' });
  });

  it('keeps the most recently used texts only', () => {
    const first = readWorkText('kept first');
    for (let at = 0; at < 70; at++) readWorkText(`filler ${String(at)}`);
    expect(readWorkText('kept first')).not.toBe(first);
    // A text read again is the newest: it outlives the ones read after it that fall off first.
    const touched = readWorkText('touched');
    for (let at = 0; at < 60; at++) readWorkText(`more ${String(at)}`);
    expect(readWorkText('touched')).toBe(touched);
  });
});

/** A reader whose worker never starts (a cold worker that is still loading), counting how often one was asked for. */
const coldReader = () => {
  let spawned = 0;
  const reader = createDurianReader({
    spawn: () => {
      spawned++;
      return new Promise<WorkerLike>(() => undefined);
    },
  });
  return { reader, spawned: () => spawned };
};

const draw = async (
  node: (reader: ReturnType<typeof coldReader>['reader']) => React.ReactElement,
  cold = coldReader(),
) => {
  const f = fixture();
  const mounted = await mount(
    withDurianReader(
      <ReferenceSurfaceProvider surface={f.surface}>{node(cold.reader)}</ReferenceSurfaceProvider>,
      cold.reader,
    ) as never,
  );
  return { ...mounted, cold };
};

describe('a Work text drawn with `readHere`', () => {
  it('is the finished document in the very first render, never pending, with a worker that never answers', async () => {
    const { container, cold, unmount } = await draw(() => (
      <HypermediaProse readHere text={'## Plan\n\n| a | b |\n| - | - |\n| 1 | 2 |'} />
    ));
    // Nothing was awaited: the document is already there, with no stand-in and nothing marked as pending.
    expect(container.querySelector('.dh-doc table')).not.toBeNull();
    expect(container.querySelector('[data-fy-hm-pending]')).toBeNull();
    expect(container.querySelector('.fy-hm-plain')).toBeNull();
    expect(cold.spawned()).toBe(0);
    await unmount();
  });

  it('draws a rewrite in the render that gets it, and asks the worker for nothing', async () => {
    const f = fixture();
    const cold = coldReader();
    const tree = (text: string) =>
      withDurianReader(
        <ReferenceSurfaceProvider surface={f.surface}>
          <HypermediaProse readHere text={text} />
        </ReferenceSurfaceProvider>,
        cold.reader,
      ) as never;
    const m = await mount(tree('First words.'));
    expect(m.container.textContent).toContain('First words.');
    await m.render(tree('Second words.'));
    expect(m.container.textContent).toContain('Second words.');
    expect(m.container.querySelector('[data-fy-hm-pending]')).toBeNull();
    expect(cold.spawned()).toBe(0);
    await m.unmount();
  });

  it('is still the worker’s when over the bound: pending, with the stand-in keeping a long text’s height', async () => {
    const { container, cold, unmount } = await draw(() => (
      <HypermediaProse readHere text={pad(WORK_SYNC_PARSE_BYTES + 100)} />
    ));
    await interact(() => Promise.resolve());
    const pending = must(container.querySelector('.fy-hm[data-fy-hm-pending]'), 'the pending view') as HTMLElement;
    expect(pending.style.minHeight).toBe(WORK_PENDING_MIN_HEIGHT);
    expect(container.querySelector('.fy-hm-plain')).not.toBeNull();
    expect(cold.spawned()).toBe(1);
    await unmount();
  });

  it('is not read here when it is still arriving, and the chat (no `readHere`) is never read here', async () => {
    const arriving = await draw(() => <HypermediaProse arriving readHere text="Still coming." />);
    await interact(() => Promise.resolve());
    expect(arriving.container.querySelector('[data-fy-hm-pending]')).not.toBeNull();
    expect(arriving.cold.spawned()).toBe(1);
    await arriving.unmount();
    const chat = await draw(() => <HypermediaProse text="A chat message." />);
    await interact(() => Promise.resolve());
    expect(chat.container.querySelector('[data-fy-hm-pending]')).not.toBeNull();
    expect(chat.container.querySelector('.fy-hm')?.getAttribute('style')).toBeNull();
    expect(chat.cold.spawned()).toBe(1);
    await chat.unmount();
  });
});

describe('what a view says it has on screen (`onShown`)', () => {
  const seen = () => {
    const log: string[] = [];
    return { log, onShown: (text: string) => void log.push(text) };
  };

  it('is the text it drew, and the next one when it is rewritten', async () => {
    const f = fixture();
    const { log, onShown } = seen();
    const tree = (text: string) =>
      inShell(
        <ReferenceSurfaceProvider surface={f.surface}>
          <HypermediaProse onShown={onShown} readHere text={text} />
        </ReferenceSurfaceProvider>,
      ) as never;
    const m = await mount(tree('One.'));
    await m.render(tree('Two.'));
    expect(log).toEqual(['One.', 'Two.']);
    await m.unmount();
  });

  it('is the whole message once, when it is cut at its spoken lines', async () => {
    const f = fixture();
    const { log, onShown } = seen();
    const text = 'Before.\n\n<voice>Said aloud.</voice>\n\nAfter.';
    const m = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={f.surface}>
          <HypermediaProse onShown={onShown} readHere text={text} />
        </ReferenceSurfaceProvider>,
      ) as never,
    );
    expect(log).toEqual([text]);
    await m.unmount();
  });
});

describe('a Work text on the server snapshot', () => {
  it('is the finished document in the markup itself: a small text needs no effect to be read', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const markup = renderToStaticMarkup(
      withDurianReader(<HypermediaProse readHere text={'A **bold** claim.'} />, coldReader().reader),
    );
    expect(markup).toContain('<strong>bold</strong>');
    expect(markup).not.toContain('data-fy-hm-pending');
  });
});
