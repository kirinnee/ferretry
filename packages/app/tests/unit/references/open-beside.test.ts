import { describe, expect, it } from 'bun:test';
import { besideWay, chatAddress } from '../../../src/references/open-beside.ts';

const base = { inSheet: false, workspaceHere: false, own: undefined, daemon: 'ws', ferret: 'zoe' } as const;

describe('besideWay: how a press gets the tab SEEN', () => {
  it('asks only, in the chat itself', () => {
    expect(besideWay({ ...base, workspaceHere: true })).toBe('ask-only');
  });
  it("asks, then takes the sheet away, when the sheet stands over this ferret's own chat", () => {
    expect(besideWay({ ...base, inSheet: true, own: 'ws/zoe' })).toBe('ask-then-close');
  });
  it("goes to the ferret's chat first when the sheet stands over another page or another ferret", () => {
    expect(besideWay({ ...base, inSheet: true, own: null })).toBe('go-then-ask');
    expect(besideWay({ ...base, inSheet: true, own: 'ws/kai' })).toBe('go-then-ask');
  });
  it('goes to the chat from a page that is not a workspace (a task page, a topic page)', () => {
    expect(besideWay(base)).toBe('go-then-ask');
  });
  it('only asks when there is no ferret or no machine to go to', () => {
    expect(besideWay({ ...base, ferret: undefined })).toBe('ask-only');
    expect(besideWay({ ...base, daemon: undefined, inSheet: true })).toBe('ask-only');
  });
  it('names the chat by its address', () => {
    expect(chatAddress('ws', 'zoe')).toBe('/d/ws/ferrets/zoe/chat');
  });
});
