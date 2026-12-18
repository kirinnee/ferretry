/** The request seam: a plugin's background view registers its kind for one machine, and the Requests modal reads it back. */
import { describe, expect, it } from 'bun:test';
import {
  openRequest,
  type RequestKind,
  requestOpens,
  useRegisterRequestKind,
  useRequestKinds,
} from '../../../src/index.ts';
import { ensureDom, interact, mount } from '../../../src/testing/index.ts';

ensureDom();

const kind = (): RequestKind => ({ list: async () => [] });

function Registrar({ daemon, id, of }: { readonly daemon: string; readonly id: string; readonly of: RequestKind }) {
  useRegisterRequestKind(daemon, id, of);
  return null;
}

describe('the request seam', () => {
  it('gives the reader the kinds of ITS machine, in registration order, and takes one back when its view unmounts', async () => {
    const seen: (readonly RequestKind[])[] = [];
    const Reader = ({ daemon }: { readonly daemon: string }) => {
      seen.push(useRequestKinds(daemon));
      return null;
    };
    const one = kind();
    const two = kind();
    const elsewhere = kind();
    const mounted = await mount(
      <>
        <Reader daemon="m" />
        <Registrar daemon="m" id="one" of={one} />
        <Registrar daemon="m" id="two" of={two} />
        <Registrar daemon="other" id="one" of={elsewhere} />
      </>,
    );
    expect(seen.at(-1)).toEqual([one, two]);
    await mounted.unmount();
    const after = await mount(<Reader daemon="m" />);
    await interact(() => undefined);
    expect(seen.at(-1)).toEqual([]);
    await after.unmount();
  });

  it('replaces a kind of the same id, and a stale leaver never removes its replacement', async () => {
    const seen: (readonly RequestKind[])[] = [];
    const Reader = () => {
      seen.push(useRequestKinds('m2'));
      return null;
    };
    const first = kind();
    const second = kind();
    const early = await mount(<Registrar daemon="m2" id="x" of={first} />);
    const late = await mount(<Registrar daemon="m2" id="x" of={second} />);
    const reader = await mount(<Reader />);
    expect(seen.at(-1)).toEqual([second]);
    await early.unmount();
    await interact(() => undefined);
    expect(seen.at(-1)).toEqual([second]);
    await late.unmount();
    await reader.unmount();
  });
});

describe('opening one Request', () => {
  it('hands a sibling plugin’s open to the modal of that machine, once, and tells a modal already listening', () => {
    // `openRequest` is the shell's own API: a sibling plugin's app half imports it from `@ferretry/app` (never from Asks).
    const heard: string[] = [];
    const stop = requestOpens.subscribe(daemon => heard.push(daemon));
    openRequest({ daemon: 'open-m', ask: 'A7' });
    expect(heard).toEqual(['open-m']);
    expect(requestOpens.take('open-m')).toBe('A7');
    expect(requestOpens.take('open-m')).toBeUndefined();
    // The last open of a machine wins, and another machine is not told of it.
    openRequest({ daemon: 'open-m', ask: 'A1' });
    openRequest({ daemon: 'open-m', ask: 'A2' });
    expect(requestOpens.take('open-m')).toBe('A2');
    expect(requestOpens.take('elsewhere')).toBeUndefined();
    stop();
    openRequest({ daemon: 'open-m', ask: 'A3' });
    expect(heard).toEqual(['open-m', 'open-m', 'open-m']);
    requestOpens.take('open-m');
  });
});
