/**
 * `<voice>` lines in an assistant message: drawn as speaker lines (`voice-line.tsx`), through the REAL `HypermediaProse`, in
 * a real DOM (happy-dom). Prose around them is still read as Durian hypermedia; code that only SHOWS the tag stays code.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);

const draw = async (text: string, arriving = false) => {
  const f = fixture();
  const mounted = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={f.surface}>
        <HypermediaProse arriving={arriving} text={text} />
      </ReferenceSurfaceProvider>,
    ) as never,
  );
  await interact(() => Promise.resolve());
  await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  return mounted;
};

const lines = (root: ParentNode): { readonly words: string; readonly state: string | null }[] =>
  [...root.querySelectorAll('[data-fy-voice-line]')].map(line => ({
    words: line.querySelector('.fy-voice-line__words')?.textContent ?? '',
    state: line.getAttribute('data-fy-voice-line'),
  }));

describe('a spoken line in a reply', () => {
  it('is a speaker line, and the tag is not shown as text', async () => {
    const { container, unmount } = await draw('Checking the tests.\n\n<voice>Let me check.</voice>\n\nDone.');
    expect(lines(container)).toEqual([{ words: 'Let me check.', state: 'closed' }]);
    expect(container.textContent).not.toContain('<voice>');
    expect(container.textContent).toContain('Checking the tests.');
    expect(container.textContent).toContain('Done.');
    await unmount();
  });

  it('draws the opening and the closing line of a long answer, with the work between them as prose', async () => {
    const { container, unmount } = await draw(
      ['<voice>On it.</voice>', '', '## Result', '', '- one', '- two', '', '<voice>All three pass.</voice>'].join('\n'),
    );
    expect(lines(container).map(line => line.words)).toEqual(['On it.', 'All three pass.']);
    expect(container.querySelectorAll('.dh-doc ul li').length).toBe(2);
    await unmount();
  });

  it('keeps words as text, never as markup', async () => {
    const { container, unmount } = await draw('<voice>I <b>said</b> **this**</voice>');
    expect(lines(container)[0]?.words).toBe('I <b>said</b> this');
    expect(container.querySelector('[data-fy-voice-line] b')).toBeNull();
    await unmount();
  });

  it('leaves a tag inside a code fence or a code span as the code it is', async () => {
    const { container, unmount } = await draw(
      `Say it like this: \`<voice>hi</voice>\`\n\n${FENCE}\n<voice>hi</voice>\n${FENCE}`,
    );
    expect(lines(container)).toEqual([]);
    expect(container.textContent).toContain('<voice>hi</voice>');
    await unmount();
  });

  it('draws an unclosed tag in a finished message as the spoken line it was, with no raw tag', async () => {
    const { container, unmount } = await draw('Hello.\n\n<voice>never closed');
    expect(lines(container)).toEqual([{ words: 'never closed', state: 'closed' }]);
    expect(container.textContent).not.toContain('<voice>');
    await unmount();
  });

  it('draws a five-paragraph answer with markdown as ONE spoken line and never a raw tag', async () => {
    const answer =
      '<voice>Small folder with three files.\n\nThe **README** is a one-line note.\n\n- eggs\n- milk\n\nSee `pets.csv` for the ferrets.\n\nNothing hidden.</voice>';
    const { container, unmount } = await draw(answer);
    // It holds inline code, so the one speaker line is drawn as written: its list and its code are kept.
    expect(lines(container).map(line => line.state)).toEqual(['closed']);
    const line = container.querySelector('[data-fy-voice-line]');
    expect(line?.querySelectorAll('li').length).toBe(2);
    expect(line?.querySelector('code')?.textContent).toBe('pets.csv');
    expect(line?.textContent).toContain('Nothing hidden.');
    expect(container.textContent).not.toMatch(/<\/?voice>/u);
    await unmount();
  });

  it('shows inline code in a wrapped answer exactly as written, arriving and finished', async () => {
    for (const [text, arriving] of [
      ['<voice>Set `FERRET__MODE=*` before starting the service.', true],
      ['<voice>Set `FERRET__MODE=*` before starting the service.</voice>', true],
      ['<voice>Set `FERRET__MODE=*` before starting the service.</voice>', false],
    ] as const) {
      const { container, unmount } = await draw(text, arriving);
      const line = container.querySelector('[data-fy-voice-line]');
      expect(line?.querySelector('code')?.textContent).toBe('FERRET__MODE=*');
      expect(line?.textContent).toContain('before starting the service.');
      expect(container.textContent).not.toContain('FERRETMODE');
      expect(container.textContent).not.toMatch(/<\/?voice>/u);
      await unmount();
    }
  });

  it('keeps a code-only indented block as code', async () => {
    const { container, unmount } = await draw('<voice>\n\n    npm test -- --watch\n\n</voice>');
    expect(container.querySelector('pre')?.textContent).toContain('npm test -- --watch');
    expect(container.textContent).not.toMatch(/<\/?voice>/u);
    await unmount();
  });

  it('never shows a raw tag when the closing tag is still being typed', async () => {
    const { container, unmount } = await draw('<voice>First part.\n\nSecond part</voi', true);
    expect(lines(container)).toEqual([{ words: 'First part. Second part', state: 'open' }]);
    expect(container.textContent).not.toMatch(/<\/?voi/u);
    await unmount();
  });

  it('draws an unclosed tag as an open line while the message is arriving', async () => {
    const { container, unmount } = await draw('Hello.\n\n<voice>Let me ch', true);
    expect(lines(container)).toEqual([{ words: 'Let me ch', state: 'open' }]);
    await unmount();
  });

  it('never flashes the opener: a chunk that ends in it, then words, then the closer', async () => {
    for (const chunk of [
      'Before.\n\n<voice>',
      'Before.\n\n<voice>\n',
      'Before.\n\n<voice>\n\nOn it',
      'Before.\n\n<voice>On it.</voi',
      'Before.\n\n<voice>On it.</voice>',
    ]) {
      const { container, unmount } = await draw(chunk, true);
      expect(container.textContent).not.toMatch(/<\/?voi?c?e?>?/u);
      expect(container.textContent).toContain('Before.');
      await unmount();
    }
  });

  it('keeps the code of a wrapped answer in the chat, open and finished, and says only the words', async () => {
    const answer = `<voice>Run this command.\n\n${FENCE}sh\ngit status --short\n${FENCE}\n\nThen tell me.</voice>`;
    for (const arriving of [true, false]) {
      const { container, unmount } = await draw(answer, arriving);
      const line = container.querySelector('[data-fy-voice-line]');
      expect(line?.querySelector('pre, code')?.textContent).toContain('git status --short');
      expect(line?.textContent).toContain('Then tell me.');
      expect(lines(container).map(each => each.state)).toEqual(['closed']);
      expect(container.textContent).not.toMatch(/<\/?voice>/u);
      await unmount();
    }
    const open = await draw(`<voice>Run this.\n\n${FENCE}sh\ngit status`, true);
    expect(open.container.textContent).toContain('git status');
    expect(open.container.textContent).not.toContain('<voice>');
    await open.unmount();
  });

  it('is a plain document when there is no voice line', async () => {
    const { container, unmount } = await draw('Just a reply.');
    expect(lines(container)).toEqual([]);
    expect(container.querySelectorAll('.dh-doc').length).toBe(1);
    await unmount();
  });
});
