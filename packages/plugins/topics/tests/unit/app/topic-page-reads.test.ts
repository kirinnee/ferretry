/** THE PAGE LAST READ UNDER EACH GROUP, per topic and device: kept in the browser, and never a reason for a page to fail. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { pagesReadOf } from '../../../app/lib/topic-page-reads.ts';

ensureDom();

const KEY = 'fy.topic.pages-read:d1:A1';

afterEach(() => {
  globalThis.localStorage.clear();
});

describe('the page last read under a group', () => {
  it('is kept per topic, case aside, and comes back on the next visit', () => {
    const first = pagesReadOf('d1', 'A1');
    expect(first.get('Plan')).toBeUndefined();
    first.set('Plan', 'costs');
    expect(first.get('plan')).toBe('costs');
    expect(pagesReadOf('d1', 'A1').get('PLAN')).toBe('costs');
    expect(pagesReadOf('d1', 'A2').get('Plan')).toBeUndefined();
    expect(pagesReadOf('d2', 'A1').get('Plan')).toBeUndefined();
  });

  it('reads nothing from a value that is not what was written (not JSON, not an object, not words)', () => {
    for (const stored of ['not json', 'null', '"words"', '[1, 2]']) {
      globalThis.localStorage.setItem(KEY, stored);
      expect(pagesReadOf('d1', 'A1').get('plan')).toBeUndefined();
    }
    globalThis.localStorage.setItem(KEY, JSON.stringify({ plan: 7, dates: 'd' }));
    const read = pagesReadOf('d1', 'A1');
    expect(read.get('plan')).toBeUndefined();
    expect(read.get('dates')).toBe('d');
  });

  it('keeps a read for this visit when the browser refuses to store it', () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error('full');
        },
      },
    });
    try {
      const read = pagesReadOf('d1', 'A1');
      read.set('Plan', 'dates');
      expect(read.get('Plan')).toBe('dates');
    } finally {
      if (real !== undefined) Object.defineProperty(globalThis, 'localStorage', real);
    }
  });
});
