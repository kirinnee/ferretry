import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { heldAskKey, loopsAskCardOf, OLD_TRIP_ASK_PREFIX, watchAskKey } from '../../../contract/ask-keys.ts';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { visibleParts } from '../../../app/lib/ask-words.ts';
import { DIGEST, fakeClient, flush, watchRow } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

describe('the ask:loops renderer', () => {
  test('a key that names no card draws nothing and asks the daemon nothing', async () => {
    for (const raiseKey of [
      `${OLD_TRIP_ASK_PREFIX}F12:g1:3`,
      'vault.input:abc',
      'loops.watch:F12:short',
      '',
      undefined,
    ]) {
      const { client, calls } = fakeClient({});
      const Card = loopsAskRenderer(client);
      mounted = await mount(<Card value={{ raiseKey, subject: 'x' }} />);
      await flush();
      expect(mounted.container.innerHTML).toBe('');
      expect(calls).toEqual([]);
      await mounted.unmount();
      mounted = null;
    }
    const { client } = fakeClient({});
    const Card = loopsAskRenderer(client);
    mounted = await mount(<Card value={null} />);
    expect(mounted.container.innerHTML).toBe('');
  });

  test('the raise key picks the card: a watch key the watch card, a held key the stopped-loop card', async () => {
    expect(loopsAskCardOf(watchAskKey('F12', DIGEST))?.kind).toBe('watch');
    for (const task of ['F12', 'B12', 'I3', 'C9']) {
      expect(loopsAskCardOf(watchAskKey(task, DIGEST))).toMatchObject({ kind: 'watch', task });
      expect(loopsAskCardOf(heldAskKey(task, 1, 3))).toMatchObject({ kind: 'held', task });
    }
    const { client } = fakeClient({ 'GET /v1/watches/:task': () => watchRow() });
    const Card = loopsAskRenderer(client);
    mounted = await mount(<Card value={{ raiseKey: watchAskKey('F12', DIGEST), subject: 'x' }} />);
    await flush();
    expect(mounted.container.querySelector('[data-ask-card="watch"]')).not.toBeNull();
  });
});

describe('visibleParts', () => {
  test('writes out controls, bidi and zero-width characters, keeps tabs, and never cuts the text', () => {
    const text = 'a\tb\u202ec\u200bd\u0000e\nf';
    const parts = visibleParts(text);
    expect(parts.map(part => part.text).join('')).toBe('a\tb\\u202ec\\u200bd\\u0000e\\u000af');
    expect(parts.filter(part => part.escaped).map(part => part.text)).toEqual([
      '\\u202e',
      '\\u200b',
      '\\u0000',
      '\\u000a',
    ]);
    expect(visibleParts('plain words')).toEqual([{ text: 'plain words', escaped: false }]);
    expect(visibleParts('')).toEqual([]);
  });
});
