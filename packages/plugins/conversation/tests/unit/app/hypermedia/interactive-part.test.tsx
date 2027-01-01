/**
 * WHOSE CODE RUNS, AND WHEN. A ferret's message runs its interactive part; a half-written one, a stranger's text and what a person typed never do, and a
 * file asks first. Each row draws the real reader, so a pass means the page held no frame, not that a helper said so.
 */
import { describe, expect, it } from 'bun:test';
import { interact, must, settleUntil } from '@ferretry/app/testing';
import { draw, FENCE, installFrameDom, running } from './chat-draw.tsx';

installFrameDom();

const OPEN = [`${FENCE}interactive title="Rain"`, '@html', '<input type="range">', '@script', 'let n = 1;'];
const PART = [...OPEN, FENCE];
const text = (lines: readonly string[]): string => lines.join('\n');
const RUNS = { frames: 1, errors: 0 };
const NOTHING = { frames: 0, errors: 0 };
const QUIET = { standIn: null };

describe('in a message of a ferret', () => {
  it('it runs in one opaque frame, under its title, and says that it is interactive', async () => {
    const { container, unmount } = await draw(text(['Move it:', '', ...PART, '', 'Done.']));
    const frame = must(container.querySelector('iframe'), 'the frame');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.title).toBe('Rain');
    expect(container.querySelector('.fy-interactive-name')?.textContent).toBe('Rain · interactive');
    expect(container.textContent).toContain('Done.');
    // The page's own bytes are never markup of ours.
    expect(container.querySelector('input')).toBeNull();
    await unmount();
  });

  it('two of them run beside each other', async () => {
    expect(await running(text([...PART, '', ...PART]))).toEqual({ frames: 2, errors: 0 });
  });

  it('one that is no part is the code it is, with no word lost', async () => {
    const { container, unmount } = await draw(text([`${FENCE}interactive`, '<p>no section</p>', FENCE]));
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('<p>no section</p>');
    await unmount();
  });
});

describe('a part that is not whole yet never runs', () => {
  const quoted = PART.map(line => `> ${line}`);
  for (const [name, lines] of [
    ['a fence with no end', OPEN],
    ['one in a list item with no end', ['- item', '', ...OPEN.map(line => `  ${line}`)]],
    ['one whose end carries more letters', [...OPEN, `${FENCE}js`]],
    ['one after a fence of another language that is still open', [`${FENCE}js`, 'const x = 1;', '', ...quoted]],
    ['a whole one shown inside an open fence', [`${FENCE}${FENCE}markdown`, ...PART]],
  ] as const)
    it(`${name}, with LF, CRLF and a lone CR`, async () => {
      for (const end of ['\n', '\r\n', '\r'])
        expect({ end, ...(await running(lines.join(end))) }).toEqual({ end, ...NOTHING });
    });

  it('while a message arrives, an end that is its last line is no end yet', async () => {
    expect(await running(text(PART), { arriving: true })).toEqual(NOTHING);
    expect(await running(text([...PART, '']), { arriving: true })).toEqual(RUNS);
    expect(await running(text(PART))).toEqual(RUNS);
  });

  it('a whole one before an open fence runs, and nothing from the open fence on does', async () => {
    expect(await running(text([...PART, '', ...OPEN]))).toEqual(RUNS);
  });
});

describe('shown as an example, it is code', () => {
  for (const [name, lines] of [
    ['inside a longer fence', [`${FENCE}${FENCE}markdown`, ...PART, `${FENCE}${FENCE}`]],
    ['in a quote', PART.map(line => `> ${line}`)],
  ] as const)
    it(name, async () => {
      const { container, unmount } = await draw(text(lines));
      expect(container.querySelector('iframe')).toBeNull();
      expect(container.textContent).toContain('let n = 1;');
      await unmount();
    });
});

describe('whose words they are', () => {
  it('a text of strangers and what a person typed show the code, and offer nothing to press', async () => {
    for (const more of [{ strangers: QUIET }, { typed: text(PART) }, { by: 'person' as const }]) {
      const { container, unmount } = await draw(text(PART), more);
      expect(container.querySelector('iframe, [data-fy-interactive]')).toBeNull();
      expect(container.textContent).toContain('let n = 1;');
      await unmount();
    }
  });

  it('a page of a ferret’s, read like a file, runs it at once', async () => {
    expect(await running(text(PART), { fileKey: 'page:design' })).toEqual(RUNS);
  });

  it('a line a person wrote to be said aloud is the text it is', async () => {
    const { container, unmount } = await draw('<voice>Water the beds.</voice>', { by: 'person' });
    expect(container.textContent).toContain('<voice>');
    await unmount();
  });

  it('where nobody said whose words they are, a file among them, it asks first by its name, and runs after the press', async () => {
    expect(await running(text(PART), { by: undefined } as never)).toEqual(NOTHING);
    const { container, unmount } = await draw(text(PART), { by: undefined, fileKey: 'file:notes.md' } as never);
    expect(container.querySelector('iframe')).toBeNull();
    const ask = must(container.querySelector<HTMLButtonElement>('button[data-fy-interactive="asks"]'), 'the button');
    expect(ask.textContent?.trim()).toBe('Run “Rain”');
    await interact(() => ask.click());
    await settleUntil(() => container.querySelector('iframe') !== null, 'the frame', interact);
    await unmount();
  });
});
