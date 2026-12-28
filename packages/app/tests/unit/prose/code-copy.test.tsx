import { describe, expect, it } from 'bun:test';
import { CodeCopy } from '../../../src/prose/code-copy.tsx';
import { Markdown } from '../../../src/prose/markdown.tsx';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import { interact, mount, must } from '../../support/dom.ts';

const button = (root: ParentNode) => must(root.querySelector<HTMLButtonElement>('.fy-code-copy'), 'the Copy button');

describe('Copy on a block of code', () => {
  it('copies the text exactly, says so, and is itself again after a moment', async () => {
    const copied: string[] = [];
    const text = '  if (a) {\n\tb();\n  }\n';
    const clock = installManualClock();
    const view = await mount(<CodeCopy text={text} write={async value => void copied.push(value)} />);
    expect(button(view.container).getAttribute('aria-label')).toBe('Copy code');
    await interact(async () => button(view.container).click());
    expect(copied).toEqual([text]);
    expect(button(view.container).dataset['codeCopy']).toBe('copied');
    expect(button(view.container).getAttribute('aria-label')).toBe('Copied');
    await interact(() => clock.advance(1_900));
    expect(button(view.container).dataset['codeCopy']).toBe('copied');
    await interact(() => clock.advance(100));
    expect(button(view.container).dataset['codeCopy']).toBe('idle');
    await view.unmount();
    clock.restore();
  });

  it('says so when the browser refuses', async () => {
    const view = await mount(<CodeCopy text="x" write={async () => Promise.reject(new Error('no'))} />);
    await interact(async () => button(view.container).click());
    expect(button(view.container).getAttribute('aria-label')).toContain('blocked');
    await view.unmount();
  });

  it('stands on every fence of Markdown and on no inline code, and a surface with its own copy keeps that one', async () => {
    const text = 'Run `it`:\n\n```sh\nfirst\n  second\n```\n';
    const view = await mount(<Markdown text={text} />);
    expect(view.container.querySelectorAll('.fy-code-copy')).toHaveLength(1);
    expect(view.container.querySelector('.fy-code pre')?.textContent).toBe('first\n  second');
    await view.render(<Markdown copyable={async () => undefined} text={text} />);
    expect(view.container.querySelectorAll('.fy-code-copy')).toHaveLength(0);
    expect(view.container.querySelectorAll('[data-md-copy="fence"]')).toHaveLength(1);
    await view.unmount();
  });
});
