import { describe, expect, it } from 'bun:test';
import { quoteOf, withQuote } from '../../../app/features/compose/quote.ts';
import { addressOfLink, openPrKey, parseAddress } from '../../../app/features/project-side/open-pr.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';

describe('the address of a PR kept for a ferret', () => {
  it('reads a PR link of the app, with or without the CI tab, and no other link', () => {
    const address = { project: PROJECT, owner: 'octo', name: 'demo', number: 9 };
    expect(addressOfLink(`/d/studio/pulls/${PROJECT}/octo~demo/9`)).toEqual(address);
    expect(addressOfLink(`/d/studio/pulls/${PROJECT}/octo~demo/9/ci?x=1`)).toEqual(address);
    expect(addressOfLink(`/d/studio/pulls/${PROJECT}/octo~demo/runs/9`)).toBeUndefined();
    expect(addressOfLink(`/d/studio/pulls/${PROJECT}/octo~demo/0`)).toBeUndefined();
    expect(addressOfLink('/d/studio/projects')).toBeUndefined();
  });

  it('trusts nothing stored that is not exactly an address', () => {
    expect(parseAddress(JSON.stringify({ project: PROJECT, owner: 'octo', name: 'demo', number: 9 }))?.number).toBe(9);
    expect(parseAddress(null)).toBeUndefined();
    expect(parseAddress('{')).toBeUndefined();
    expect(parseAddress(JSON.stringify({ project: 'x', owner: 'octo', name: 'demo', number: 9 }))).toBeUndefined();
    expect(parseAddress(JSON.stringify({ project: PROJECT, owner: 'octo', name: 'demo', number: -1 }))).toBeUndefined();
  });

  it('keys a ferret by its machine AND its id', () => {
    expect(openPrKey('studio', 'f1')).not.toBe(openPrKey('laptop', 'f1'));
  });
});

describe('a quote with where it is from', () => {
  it('heads the quote with the PR and the diff lines, and adds it after the draft', () => {
    const quote = quoteOf('x = 1', { path: 'src/a.ts', side: 'left', startLine: 3, line: 4 }, 'octo/demo#9');
    expect(quote.split('\n').slice(0, 3)).toEqual(['> `octo/demo#9 · src/a.ts:3-4 (old side)`', '>', '> x = 1']);
    expect(withQuote('my words', quote).startsWith('my words\n\n> `octo/demo#9')).toBe(true);
  });

  it('cleans invisible controls and cuts a 300-line quote at the limit, saying so', () => {
    const long = Array.from({ length: 300 }, (_, index) => `line ${String(index)} ${'x'.repeat(30)}`).join('\n');
    const quote = quoteOf(`a\u202Eb\u200Bc\n${long}`, undefined, 'octo/demo#9');
    expect(quote).not.toMatch(/[\u202E\u200B]/u);
    expect(quote.endsWith('> …(quote shortened)')).toBe(true);
  });
});

describe('Back and a restored PR', () => {
  it('a press of this visit may be closed by Back; a PR restored from the store never adds a step', async () => {
    const { setOpenPull, useOpenPull } = await import('../../../app/features/project-side/open-pr.ts');
    const { mount } = await import('@ferretry/app/testing');
    const { createElement } = await import('react');
    const address = { project: PROJECT, owner: 'octo', name: 'demo', number: 9 };
    const seen: boolean[] = [];
    const Probe = () => {
      seen.push(useOpenPull('studio', 'f1').byPress);
      return null;
    };
    // a stored one from "before the reload": in the store, never pressed in this visit
    window.localStorage.setItem(openPrKey('studio', 'f1'), JSON.stringify(address));
    const first = await mount(createElement(Probe));
    expect(seen.at(-1)).toBe(false);
    await first.unmount();
    setOpenPull('studio', 'f1', address, { byPress: true });
    const second = await mount(createElement(Probe));
    expect(seen.at(-1)).toBe(true);
    await second.unmount();
    setOpenPull('studio', 'f1', undefined);
    expect(window.localStorage.getItem(openPrKey('studio', 'f1'))).toBeNull();
  });
});
