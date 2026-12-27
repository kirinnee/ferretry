/** THE SIGN BEFORE EVERY REFERENCE: one table, one component, one colour; the sign never parts from its name and is never spoken. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount } from '@ferretry/app/testing';
import {
  REFERENCE_SIGNS,
  ReferenceLink,
  type ReferenceSignKey,
  referenceSignKey,
} from '../../../src/references/reference-signs.tsx';
import type { ResolvedReference } from '../../../src/references/grammar.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const daemonId = 'd1';
const sessionId = 's1';
const SAMPLES: Record<ReferenceSignKey, ResolvedReference> = {
  agent: { kind: 'agent', name: 'zelda', daemonId, sessionId },
  file: { kind: 'file', path: 'src/boats.ts', line: 12 },
  task: { kind: 'task', id: 'F12' },
  attention: { kind: 'attention', id: 'A3' },
  topic: { kind: 'topic', id: 'A13' },
  loop: { kind: 'loop', id: 'L4' },
  project: { kind: 'project', handle: 'harbour', archived: false },
  skill: { kind: 'skill', name: 'summary' },
  terminal: { kind: 'surface', surface: 'terminal', key: 'dev', daemonId, sessionId },
  browser: { kind: 'surface', surface: 'browser', key: 'shop', daemonId, sessionId },
  attachment: { kind: 'surface', surface: 'attachment', key: 'a1b2c3', label: 'prices.pdf', daemonId, sessionId },
};

const link = async (target: ResolvedReference, words: string) => {
  mounted = await mount(
    <ReferenceLink href="#x" onClick={() => undefined} target={target}>
      {words}
    </ReferenceLink>,
  );
  return mounted.container.querySelector('a') as HTMLAnchorElement;
};

describe('the table of signs', () => {
  it('holds a sign for every kind of reference, and no two kinds share one', () => {
    const keys = Object.keys(SAMPLES) as ReferenceSignKey[];
    expect(Object.keys(REFERENCE_SIGNS).sort()).toEqual([...keys].sort());
    expect(new Set(keys.map(key => REFERENCE_SIGNS[key].icon)).size).toBe(keys.length);
    for (const key of keys) expect(referenceSignKey(SAMPLES[key])).toBe(key);
  });

  it('draws each kind with its own sign before its words, hidden from a screen reader', async () => {
    for (const key of Object.keys(SAMPLES) as ReferenceSignKey[]) {
      const a = await link(SAMPLES[key], 'words');
      const sign = a.querySelector('svg');
      expect(sign?.getAttribute('data-reference-sign')).toBe(key);
      expect(sign?.getAttribute('aria-hidden')).toBe('true');
      await mounted?.unmount();
    }
  });

  it('draws only the ferret\u2019s paw solid', async () => {
    const paw = (await link(SAMPLES.agent, ':zelda')).querySelector('svg');
    expect(paw?.getAttribute('fill')).toBe('currentColor');
    await mounted?.unmount();
    const file = (await link(SAMPLES.file, '@src/boats.ts:12')).querySelector('svg');
    expect(file?.getAttribute('fill')).toBe('none');
  });
});

describe('a reference with its sign', () => {
  it('keeps the sign and the first word in one no-break run and lets the rest of a long name break', async () => {
    const a = await link(SAMPLES.file, '@src/very/long/path/boats.ts:12');
    const lead = a.querySelector('.kt-ref-lead');
    expect(lead?.querySelector('svg')).not.toBeNull();
    expect(lead?.textContent).toBe('@src/very/long');
    expect(a.textContent).toBe('@src/very/long/path/boats.ts:12');
    const said = await link(SAMPLES.task, '&F12 and more');
    expect(said.querySelector('.kt-ref-lead')?.textContent).toBe('&F12');
    expect(said.textContent).toBe('&F12 and more');
  });

  it('draws a terminal and a page by their name alone, and says what they are to a screen reader', async () => {
    const terminal = await link(SAMPLES.terminal, '%terminal:dev');
    expect(terminal.textContent).toBe('dev');
    expect(terminal.getAttribute('aria-label')).toBe('terminal dev');
    await mounted?.unmount();
    const page = await link(SAMPLES.browser, '%browser:shop');
    expect(page.textContent).toBe('shop');
    expect(page.getAttribute('aria-label')).toBe('page shop');
    await mounted?.unmount();
    const file = await link(SAMPLES.attachment, '%attachment:a1b2c3');
    expect(file.textContent).toBe('prices.pdf');
    expect(file.getAttribute('aria-label')).toBe('file prices.pdf');
    await mounted?.unmount();
    // The words of a task are its own: no label added.
    expect((await link(SAMPLES.task, '&F12')).getAttribute('aria-label')).toBeNull();
  });

  it('copies the written form of a terminal, never the short name that is drawn', async () => {
    const a = await link(SAMPLES.terminal, '%terminal:dev');
    const range = document.createRange();
    range.selectNodeContents(a);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const written: Record<string, string> = {};
    const event = new Event('copy', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    event.clipboardData = {
      setData: (type: string, value: string) => {
        written[type] = value;
      },
    };
    a.dispatchEvent(event);
    expect(written['text/plain']).toBe('%terminal:dev');
    expect(event.defaultPrevented).toBe(true);
    // A selection that is not this link alone is left to the browser.
    selection?.removeAllRanges();
    const other = new Event('copy', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    other.clipboardData = { setData: () => undefined };
    a.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it('adds to a chat of 500 references the same few nodes each, and nothing that asks the page for a size', async () => {
    mounted = await mount(
      <p>
        {Array.from({ length: 500 }, (_, index) => `&F${String(index + 1)}`).map(id => (
          <ReferenceLink href="#x" key={id} onClick={() => undefined} target={SAMPLES.task}>
            {id}
          </ReferenceLink>
        ))}
      </p>,
    );
    const anchors = [...mounted.container.querySelectorAll('a')];
    expect(anchors).toHaveLength(500);
    // One anchor, one no-break run and one sign (an svg with its paths): never a node per letter.
    expect(mounted.container.querySelectorAll('svg')).toHaveLength(500);
    expect(mounted.container.querySelectorAll('.kt-ref-lead')).toHaveLength(500);
    expect(mounted.container.querySelectorAll('*').length).toBeLessThan(500 * 6 + 2);
  });
});
