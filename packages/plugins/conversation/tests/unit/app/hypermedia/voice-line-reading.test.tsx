/**
 * The voice reading a spoken line (`conversation.reading-mark`): the words said are a CSS highlight over the line's own text,
 * the rest is dimmer, and the spoken lines of a reply sit below its prose. Real `VoiceLine` / `HypermediaProse` in happy-dom,
 * with the browser's highlight registry faked (happy-dom has none).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { readEnd } from '../../../../app/hypermedia/reading-range.ts';
import { VoiceLine } from '../../../../app/hypermedia/voice-line.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

class FakeHighlight {
  readonly ranges: unknown[];
  constructor(...ranges: unknown[]) {
    this.ranges = ranges;
  }
}

const held = new Map<string, FakeHighlight>();
const globals = globalThis as unknown as Record<string, unknown>;
const NAMES = ['CSS', 'Highlight'] as const;
let before = new Map<string, PropertyDescriptor | undefined>();

/** The registry is a read-only global in a browser and in happy-dom: replace it for one test, put it back after. */
const setGlobal = (name: string, value: unknown): void => {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};

beforeEach(() => {
  held.clear();
  before = new Map(NAMES.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  setGlobal('Highlight', FakeHighlight);
  setGlobal('CSS', { highlights: held });
});
afterEach(() => {
  for (const [name, descriptor] of before) {
    if (descriptor === undefined) delete globals[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
});

const painted = (): string => {
  const range = held.get('fy-voice-read')?.ranges[0] as Range | undefined;
  return range === undefined ? '' : range.toString();
};

const TEXT = 'Let me check the tests.';

describe('which words of a line are said', () => {
  const line = 'Let me check. Then I will run the tests.';

  it('finds the sentence in the line and counts the words said up to the mark', () => {
    expect(readEnd(line, { text: 'Then I will run the tests.', charEnd: 8 })).toBe(14 + 8);
    expect(readEnd(line, { text: 'Let me check.', charEnd: 6 })).toBe(6);
  });

  it('is null for a sentence this line does not hold, or no mark', () => {
    expect(readEnd(line, { text: 'Something else.', charEnd: 3 })).toBeNull();
    expect(readEnd(line, null)).toBeNull();
    expect(readEnd(line, { text: '   ', charEnd: 3 })).toBeNull();
  });

  it('never goes past the sentence', () => {
    expect(readEnd(line, { text: 'Let me check.', charEnd: 999 })).toBe(12);
  });
});

describe('a spoken line being read', () => {
  it('dims the line and paints the said words, leaving the text itself alone', async () => {
    const mounted = await mount((<VoiceLine mark={{ text: TEXT, charEnd: 6 }} open={false} text={TEXT} />) as never);
    const words = mounted.container.querySelector('.fy-voice-line__words');
    expect(words?.getAttribute('data-fy-reading')).toBe('on');
    expect(words?.textContent).toBe(TEXT);
    expect(words?.childNodes.length).toBe(1);
    expect(painted()).toBe('Let me');
    await mounted.render((<VoiceLine mark={{ text: TEXT, charEnd: 12 }} open={false} text={TEXT} />) as never);
    expect(painted()).toBe('Let me check');
    await mounted.render((<VoiceLine mark={null} open={false} text={TEXT} />) as never);
    expect(held.has('fy-voice-read')).toBe(false);
    expect(mounted.container.querySelector('.fy-voice-line__words')?.hasAttribute('data-fy-reading')).toBe(false);
    await mounted.unmount();
  });

  it('is plain for a line the voice is not on, and while the line is still arriving', async () => {
    const { container, unmount } = await mount(
      (
        <>
          <VoiceLine mark={{ text: 'Another line.', charEnd: 3 }} open={false} text="Let me check." />
          <VoiceLine mark={{ text: 'Let me ch', charEnd: 3 }} open text="Let me ch" />
        </>
      ) as never,
    );
    expect(container.querySelectorAll('[data-fy-reading]').length).toBe(0);
    expect(held.size).toBe(0);
    await unmount();
  });

  it('draws nothing dim in a browser with no highlight API', async () => {
    setGlobal('CSS', undefined);
    setGlobal('Highlight', undefined);
    const { container, unmount } = await mount(
      (<VoiceLine mark={{ text: 'Let me check.', charEnd: 3 }} open={false} text="Let me check." />) as never,
    );
    expect(container.querySelector('[data-fy-reading]')).toBeNull();
    await unmount();
  });
});

describe('where the spoken lines sit in a reply', () => {
  it('after all of the prose, in the order they were said', async () => {
    const f = fixture();
    const { container, unmount } = await mount(
      inShell(
        <ReferenceSurfaceProvider surface={f.surface}>
          <HypermediaProse
            text={[
              '<voice>On it.</voice>',
              '',
              'The work is below.',
              '',
              '<voice>All done.</voice>',
              '',
              'Notes at the end.',
            ].join('\n')}
          />
        </ReferenceSurfaceProvider>,
      ) as never,
    );
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    const lines = [...container.querySelectorAll('[data-fy-voice-line]')];
    expect(lines.map(line => line.querySelector('.fy-voice-line__words')?.textContent)).toEqual([
      'On it.',
      'All done.',
    ]);
    const prose = [...container.querySelectorAll('.dh-doc')];
    const last = prose[prose.length - 1] as Element;
    for (const line of lines) {
      expect(last.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    const text = container.textContent ?? '';
    expect(text.indexOf('Notes at the end.')).toBeLessThan(text.indexOf('On it.'));
    await unmount();
  });
});

describe('the strength of the words not said yet', () => {
  /** The stylesheet read as text: happy-dom resolves no `color-mix`, so the number itself is what is pinned. */
  const css = readFileSync(join(import.meta.dir, '../../../../app/hypermedia/hypermedia.css'), 'utf8');
  const rule = /\.fy-voice-line__words\[data-fy-reading='on'\]\s*\{([^}]*)\}/u.exec(css)?.[1] ?? '';

  it('start at 40% (owner 2026-12-13: 0.7 was too high), not 70%', () => {
    expect(rule).toContain('color-mix(in srgb, var(--fy-voice-ink) 40%, transparent)');
    expect(rule).not.toContain('70%');
  });

  it('become full strength as they are read: the said words take the full ink through the highlight', () => {
    const highlight = /::highlight\(fy-voice-read\)\s*\{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(highlight).toContain('color: var(--fy-voice-ink)');
    expect(rule).toContain('--fy-voice-ink: var(--fg, CanvasText)');
  });
});
