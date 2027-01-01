import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { type TagChange, TagsForm } from '../../../../app/features/header/tags-form.tsx';
import type { FerretSummary } from '../../../../contract/index.ts';
import { interact, mount, must, type Mounted } from '../support/dom.ts';
import { ferretSummary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const open = async (
  before: Partial<FerretSummary>,
  answer: (change: TagChange) => Promise<FerretSummary>,
  known: () => Promise<readonly string[]> = async () => [],
) => {
  const sent: TagChange[] = [];
  const closes: number[] = [];
  mounted = await mount(
    <TagsForm
      change={async change => {
        sent.push(change);
        return await answer(change);
      }}
      ferret={ferretSummary('f1', before)}
      known={known}
      host={{ close: () => closes.push(1), open: () => undefined, notify: () => undefined, compact: false }}
    />,
  );
  const root = mounted.container;
  const type = async (value: string): Promise<void> => {
    const field = must(root.querySelector<HTMLInputElement>('[data-ferret-tag-input]'), 'the field');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const submit = async (): Promise<void> => {
    await interact(() =>
      must(root.querySelector('form'), 'the form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    );
  };
  const shown = () => [...root.querySelectorAll('[data-ferret-tag]')].map(each => each.getAttribute('data-ferret-tag'));
  return { root, sent, closes, type, submit, shown };
};

describe('TagsForm', () => {
  it('shows the tags as they are read, also when they are read again while it is open', async () => {
    let change = (_next: FerretSummary): void => undefined;
    const host = { close: () => undefined, open: () => undefined, notify: () => undefined, compact: false };
    function Held() {
      const [ferret, setFerret] = useState(ferretSummary('f1', { tags: ['old'] }));
      change = setFerret;
      return <TagsForm change={async () => ferret} ferret={ferret} host={host} known={async () => []} />;
    }
    mounted = await mount(<Held />);
    await interact(() => change(ferretSummary('f1', { tags: ['garden'] })));
    const shown = [...mounted.container.querySelectorAll('[data-ferret-tag]')];
    expect(shown.map(each => each.getAttribute('data-ferret-tag'))).toEqual(['garden']);
  });

  it('offers the words other ferrets carry, narrowed by what is typed, and one press adds one', async () => {
    const h = await open(
      { tags: ['shop'] },
      async () => ferretSummary('f1', { tags: ['shop', 'garden'] }),
      async () => ['garden', 'shop', 'glass', 'q3'],
    );
    const offers = () => [...h.root.querySelectorAll('[data-ferret-tag-offer]')].map(each => each.textContent);
    expect(offers()).toEqual(['garden', 'glass', 'q3']);
    await h.type(' G');
    expect(offers()).toEqual(['garden', 'glass']);
    await interact(() =>
      must(h.root.querySelector<HTMLButtonElement>('[data-ferret-tag-offer="garden"]'), 'garden').click(),
    );
    expect(h.sent).toEqual([{ add: ['garden'] }]);
    expect(h.shown()).toEqual(['shop', 'garden']);
    expect(offers()).toEqual(['glass', 'q3']);
  });

  it('offers nothing when the other ferrets cannot be read, and none it has already', async () => {
    const h = await open(
      { tags: ['shop'] },
      async () => ferretSummary('f1'),
      async () => await Promise.reject(new Error('away')),
    );
    expect(h.root.querySelector('[data-ferret-tag-offer]')).toBeNull();
    expect(h.root.textContent).not.toContain('away');
  });

  it('adds a typed tag in its one spelling, shows the answer and empties the field', async () => {
    const h = await open({}, async () => ferretSummary('f1', { tags: ['garden-shed'] }));
    expect(h.root.textContent).toContain('No tags yet');
    await h.type('  Garden Shed ');
    await h.submit();
    expect(h.sent).toEqual([{ add: ['garden-shed'] }]);
    expect(h.shown()).toEqual(['garden-shed']);
    expect(h.root.querySelector<HTMLInputElement>('[data-ferret-tag-input]')?.value).toBe('');
    expect(h.closes).toEqual([]);
  });

  it('takes one away by its own button, and says which ones a ferret set', async () => {
    const h = await open({ tags: ['garden', 'night'], tagsByAgents: ['night'] }, async () =>
      ferretSummary('f1', { tags: ['night'], tagsByAgents: ['night'] }),
    );
    expect(h.root.querySelector('[data-ferret-tag="night"]')?.textContent).toContain('by a ferret');
    expect(h.root.querySelector('[data-ferret-tag="garden"]')?.textContent).toBe('garden');
    await interact(() =>
      must(h.root.querySelector<HTMLButtonElement>('[aria-label="Remove the tag garden"]'), 'x').click(),
    );
    expect(h.sent).toEqual([{ remove: ['garden'] }]);
    expect(h.shown()).toEqual(['night']);
  });

  it('says what a tag is made of beside the field, and sends nothing', async () => {
    const h = await open({}, async () => ferretSummary('f1'));
    await h.type('a/b');
    await h.submit();
    expect(h.sent).toEqual([]);
    expect(h.root.textContent).toContain('Use letters, digits and hyphens.');
  });

  it('a tag it has already is not sent again, but one a ferret set becomes yours', async () => {
    const h = await open({ tags: ['garden', 'night'], tagsByAgents: ['night'] }, async () =>
      ferretSummary('f1', { tags: ['garden', 'night'] }),
    );
    await h.type('garden');
    await h.submit();
    expect(h.sent).toEqual([]);
    await h.type('night');
    await h.submit();
    expect(h.sent).toEqual([{ add: ['night'] }]);
    expect(h.root.textContent).not.toContain('by a ferret');
  });

  it('keeps what was typed and says why when the daemon refuses', async () => {
    const h = await open({}, async () => {
      throw new Error('the tags on this machine cannot be read now, so nothing was changed');
    });
    await h.type('garden');
    await h.submit();
    expect(h.root.querySelector('[role="alert"]')?.textContent).toContain('nothing was changed');
    expect(h.root.querySelector<HTMLInputElement>('[data-ferret-tag-input]')?.value).toBe('garden');
  });

  it('at eight tags the field is gone and it says so', async () => {
    const h = await open({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }, async () => ferretSummary('f1'));
    expect(h.root.querySelector('[data-ferret-tag-input]')).toBeNull();
    expect(h.root.textContent).toContain('at most 8 tags');
  });
});
