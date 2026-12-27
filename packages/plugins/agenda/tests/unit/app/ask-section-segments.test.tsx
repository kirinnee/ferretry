/**
 * THE FOUR SEGMENTS OF AN ITEM (the four pages' agenda look, point 4): each is drawn with its NAME and its SIGN, never by colour alone; a part with no
 * words is not drawn; a part that allows something is never folded. Made-up words only.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskSection } from '../../../app/features/agenda/ask-section.tsx';
import { mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const LONG = `${'A long background that goes on and on. '.repeat(40)}`;

const NAMES: readonly (readonly [string, string, string])[] = [
  ['about', 'What you wanted', 'wanted'],
  ['basis', 'Based on', 'based'],
  ['around', 'Context', 'around'],
  ['background', 'Context', 'around'],
  ['where', 'Where we are', 'where'],
];

describe('a segment of an item', () => {
  for (const [part, name, seg] of NAMES)
    it(`${part} is called "${name}" and has a sign, whatever label the caller gave`, async () => {
      mounted = await mountShell(
        <AskSection segment docKey={`k:${part}`} label="Some old label" part={part} text="Some words." />,
      );
      const section = mounted.container.querySelector(`[data-ask-part="${part}"]`);
      expect(section?.getAttribute('data-seg')).toBe(seg);
      expect(section?.getAttribute('aria-label')).toBe(name);
      expect(section?.querySelector('.fy-ask-part__label')?.textContent).toBe(name);
      const sign = section?.querySelector(`[data-seg-sign="${seg}"]`);
      expect(sign?.getAttribute('aria-hidden')).toBe('true');
      expect(sign?.querySelector('svg')).not.toBeNull();
    });

  it('is not drawn at all when it has no words', async () => {
    mounted = await mountShell(<AskSection segment docKey="k:e" label="x" part="basis" text="   " />);
    expect(mounted.container.querySelector('[data-ask-part]')).toBeNull();
  });

  it('is called "The ferret’s own idea" when the ferret did it on its own, and "You asked:" is not drawn', async () => {
    mounted = await mountShell(
      <>
        <AskSection segment docKey="k:i1" idea label="x" part="about" text="Move the bench." />
        <AskSection segment docKey="k:i2" label="x" part="about" text="Not asked by you: Move the bench." />
        <AskSection segment docKey="k:i3" label="x" part="about" text="You asked: Where do we go when it rains?" />
      </>,
    );
    const heads = [...mounted.container.querySelectorAll('.fy-ask-part__label')].map(each => each.textContent);
    expect(heads).toEqual(['The ferret’s own idea', 'The ferret’s own idea', 'What you wanted']);
    const texts = [...mounted.container.querySelectorAll('.fy-ask-part__text')].map(each => each.textContent);
    expect(texts[1]).toContain('Move the bench.');
    expect(texts[1]).not.toContain('Not asked by you');
    expect(texts[2]).toContain('Where do we go when it rains?');
    expect(texts[2]).not.toContain('You asked');
  });

  it('is no segment on a push question, a permission, a notice or a program item: its label, no sign, "You asked:" and every word as written', async () => {
    const approval = 'You asked: No pull request: deletes main. Yes lets only this one deletion through.';
    mounted = await mountShell(
      <AskSection idea docKey="k:w2" label="What this is about" part="about" text={approval} />,
    );
    const part = mounted.container.querySelector('[data-ask-part="about"]');
    expect(part?.hasAttribute('data-seg')).toBe(false);
    expect(part?.getAttribute('aria-label')).toBe('What this is about');
    expect(part?.querySelector('[data-seg-sign]')).toBeNull();
    expect(part?.querySelector('.fy-ask-part__text')?.textContent).toContain(approval);
    expect(mounted.container.textContent).not.toContain('The ferret’s own idea');
  });

  it('puts the name INSIDE the box that may be cut, as its first piece, so a cut part has no column beside the name', async () => {
    mounted = await mountShell(<AskSection segment brief docKey="k:c" label="x" part="about" text={LONG} />);
    const text = mounted.container.querySelector('.fy-ask-part__text');
    expect(text?.firstElementChild?.className).toBe('fy-ask-part__head');
    expect(text?.querySelector('.fy-ask-part__prose')).not.toBeNull();
  });

  it('keeps the name of a task result card (ownName) and draws no sign on a part that is no segment', async () => {
    mounted = await mountShell(
      <>
        <AskSection segment docKey="k:o" label="What Nova says" ownName part="background" text="All done." />
        <AskSection segment docKey="k:l" label="Links" part="links" text="A link." />
      </>,
    );
    const [card, links] = [...mounted.container.querySelectorAll('[data-ask-part]')];
    expect(card?.getAttribute('aria-label')).toBe('What Nova says');
    expect(card?.hasAttribute('data-seg')).toBe(false);
    expect(links?.querySelector('[data-seg-sign]')).toBeNull();
  });

  it('is never folded when a press under it allows something', async () => {
    mounted = await mountShell(
      <>
        <AskSection segment docKey="k:s1" label="x" part="around" shut text={LONG} />
        <AskSection segment allows docKey="k:s2" label="x" part="around" shut text={LONG} />
        <AskSection segment allows brief docKey="k:s3" label="x" part="about" text={LONG} />
      </>,
    );
    const [shut, allowed, briefAllowed] = [...mounted.container.querySelectorAll('[data-ask-part]')];
    expect(shut?.querySelector('[aria-expanded="false"]')).not.toBeNull();
    expect(allowed?.querySelector('[aria-expanded]')).toBeNull();
    expect(allowed?.querySelector('.fy-ask-part__text')).not.toBeNull();
    expect(briefAllowed?.querySelector('[data-ask-more-words]')).toBeNull();
    expect(briefAllowed?.querySelector('[data-brief]')).toBeNull();
  });
});
