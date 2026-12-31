/** A PERSON'S OWN WORDS lose no letter when the marks among them are drawn. */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { mount } from '@ferretry/app/testing';
import { asTyped } from '../../../../app/hypermedia/as-typed.ts';
import { OwnText } from '../../../../app/hypermedia/own-text.tsx';
import { untilDrawn } from '../../../support/durian-reader.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const { surface } = fixture();

const drawn = async (body: string) => {
  const view = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={surface}>
        <OwnText body={body} />
      </ReferenceSurfaceProvider>,
    ) as never,
  );
  await untilDrawn(view.container, '.dh-doc');
  return view;
};

describe('a person’s own words with a mark in them', () => {
  for (const words of [
    '2*3*4 pots',
    'a List<Rose> and <b>not bold</b>',
    'the folder C:\\*\\_beds',
    '&amp; is written so, and &#42; too',
    'snake_case_name and __init__.py',
    'two  spaces, a [box] and 5 < 6 > 4',
    'a line\nand the next line',
  ])
    it(`keep every letter: ${JSON.stringify(words)}`, async () => {
      const view = await drawn(`**Now** ${words}`);
      expect(view.container.querySelector('strong')?.textContent).toBe('Now');
      expect(view.container.querySelector('.dh-doc')?.textContent?.trim()).toBe(`Now ${words}`);
      expect(view.container.querySelector('em, b, strong strong')).toBeNull();
      await view.unmount();
    });

  it('keep what stands in code, and draw its box', async () => {
    const view = await drawn(
      `Run \`a*b*c <x> &amp; C:\\*\`:\n\n${FENCE}ts\nconst a: List<Rose> = 2*3*4; // \\* &amp;\n${FENCE}`,
    );
    const code = [...view.container.querySelectorAll('code')].map(each => each.textContent?.trim());
    expect(code).toEqual(['a*b*c <x> &amp; C:\\*', 'const a: List<Rose> = 2*3*4; // \\* &amp;']);
    await view.unmount();
  });
});

describe('what the reader gets', () => {
  it('is what was typed where no letter could be taken away', () => {
    for (const text of [
      '**bold** and _slant_',
      '# A plan\n\n- one\n- two',
      '[a](https://a.example/?b=1&c=2)',
      '<https://a.example>',
    ])
      expect(asTyped(text)).toBe(text);
  });

  it('has a fence left alone until it closes, and what stands after it is words again', () => {
    expect(asTyped(`~~~~\n2*3\n~~~\n2*3\n~~~~\n2*3`)).toBe('~~~~\n2*3\n~~~\n2*3\n~~~~\n2\\*3');
  });
});
