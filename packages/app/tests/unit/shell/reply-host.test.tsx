import { afterEach, describe, expect, test } from 'bun:test';
import { createPortal } from 'react-dom';
import { replyHostKey, useReplyHostClaim, useReplyHostSeat } from '../../../src/index.ts';
import { useClaimedReplyHost } from '../../../src/shell/reply-host.tsx';
import { type Mounted, mount } from '../../support/dom.ts';
import { settle } from './frame-fixtures.tsx';

/**
 * THE REPLY HOST: a chat seats a node for its own box, an item of the same ferret claims it and draws its reply box there, the chat hides
 * its own box meanwhile, and the overlay's frame learns where the box stands. No host for another ferret: the item draws inline.
 */
const KEY = replyHostKey('d1', 'f1');

const Chat = ({ id, probe }: { readonly id: string; readonly probe: (claimed: boolean) => void }) => {
  const { seat, claimed } = useReplyHostSeat(replyHostKey('d1', id));
  probe(claimed);
  return (
    <div data-testid={`chat-${id}`}>
      <div data-testid={`own-${id}`} style={{ display: claimed ? 'none' : 'block' }}>
        own box
      </div>
      <div data-testid={`host-${id}`} ref={seat} />
    </div>
  );
};

const Item = ({ ferret }: { readonly ferret: string }) => {
  const node = useReplyHostClaim(replyHostKey('d1', ferret));
  const box = <span data-testid="reply">reply box</span>;
  return <div data-testid="item">{node === null ? box : createPortal(box, node)}</div>;
};

const Frame = ({ withItem, itemFerret }: { readonly withItem: boolean; readonly itemFerret: string }) => (
  <>
    <Chat id="f1" probe={() => {}} />
    {withItem ? <Item ferret={itemFerret} /> : null}
    <Claimed />
  </>
);
const Claimed = () => <i data-testid="claimed">{useClaimedReplyHost() === null ? 'none' : 'at-host'}</i>;

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('the reply host', () => {
  test('an item of the same ferret draws its box in the chat place, the chat hides its own, and the frame knows; closing gives it back', async () => {
    view = await mount(<Frame itemFerret="f1" withItem={false} />);
    expect(KEY).toBe('d1/f1');
    expect(q('reply')).toBeNull();
    expect(q('own-f1')?.style.display).toBe('block');
    await view.render(<Frame itemFerret="f1" withItem />);
    await settle();
    expect(q('host-f1')?.contains(q('reply'))).toBe(true);
    expect(q('own-f1')?.style.display).toBe('none');
    expect(q('claimed')?.textContent).toBe('at-host');
    await view.render(<Frame itemFerret="f1" withItem={false} />);
    await settle();
    expect(q('reply')).toBeNull();
    expect(q('own-f1')?.style.display).toBe('block');
    expect(q('claimed')?.textContent).toBe('none');
  });

  test("an item of ANOTHER ferret draws its own box inline and the chat's box stays", async () => {
    view = await mount(<Frame itemFerret="f2" withItem />);
    await settle();
    expect(q('item')?.contains(q('reply'))).toBe(true);
    expect(q('host-f1')?.contains(q('reply'))).toBe(false);
    expect(q('own-f1')?.style.display).toBe('block');
    expect(q('claimed')?.textContent).toBe('none');
  });
});
