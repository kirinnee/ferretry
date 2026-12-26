import { afterEach, describe, expect, it } from 'bun:test';
import {
  clearForegroundPinScope,
  daemonFerretScope,
  getForegroundPinScope,
  setForegroundPinScope,
} from '../../../src/compose/ferret-scope.ts';

/** The pane in front: last one in on top, each leaving takes out only its own claim. */
afterEach(() => setForegroundPinScope(null));

const scope = (ferret: string, item?: string) => daemonFerretScope({ daemonId: 'd1' }, ferret, item);

describe('the foreground pane', () => {
  it("is the chat again when an item's chat of the SAME ferret that stood over it goes", () => {
    const chat = scope('f1');
    const itemChat = scope('f1');
    setForegroundPinScope(chat);
    setForegroundPinScope(itemChat);
    expect(getForegroundPinScope()).toBe(itemChat);
    clearForegroundPinScope(itemChat);
    expect(getForegroundPinScope(), 'the chat below is still in front').toBe(chat);
  });

  it('is the chat again when an item of ANOTHER ferret stood over it and goes', () => {
    const chat = scope('f1');
    const other = scope('f2', 'A3');
    setForegroundPinScope(chat);
    setForegroundPinScope(other);
    expect(getForegroundPinScope()).toBe(other);
    clearForegroundPinScope(other);
    expect(getForegroundPinScope()).toBe(chat);
  });

  it('is nothing when nothing is open, a leaving pane that never claimed changes nothing, and null says nothing is in front', () => {
    expect(getForegroundPinScope()).toBeNull();
    const chat = scope('f1');
    setForegroundPinScope(chat);
    clearForegroundPinScope(scope('f9'));
    expect(getForegroundPinScope()).toBe(chat);
    clearForegroundPinScope(chat);
    expect(getForegroundPinScope()).toBeNull();
    setForegroundPinScope(chat);
    setForegroundPinScope(null);
    expect(getForegroundPinScope()).toBeNull();
  });

  it('takes a leaving pane out by its key when it is an equal scope made again, and does not claim twice for one scope', () => {
    const chat = scope('f1');
    setForegroundPinScope(chat);
    setForegroundPinScope(chat);
    clearForegroundPinScope(scope('f1'));
    expect(getForegroundPinScope()).toBeNull();
  });
});
