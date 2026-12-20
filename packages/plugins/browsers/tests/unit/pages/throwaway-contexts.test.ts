import { describe, it } from 'bun:test';
import should from 'should';
import { ThrowawayContexts } from '../../../daemon/worker/throwaway-contexts.ts';

/** A page and a context as the worker sees them, enough for the lifecycle: pages open, popups appear, pages close. */
class FakePage {
  closed = false;
  isClosed(): boolean {
    return this.closed;
  }
}
class FakeContext {
  readonly open: FakePage[] = [];
  discarded = false;
  private watchers: ((popup: FakePage) => void)[] = [];
  async newPage(): Promise<FakePage> {
    const page = new FakePage();
    this.open.push(page);
    return page;
  }
  pages(): readonly FakePage[] {
    return this.open;
  }
  on(_event: 'page', listener: (popup: FakePage) => void): void {
    this.watchers.push(listener);
  }
  popup(): FakePage {
    const page = new FakePage();
    this.open.push(page);
    for (const watch of this.watchers) watch(page);
    return page;
  }
  async close(): Promise<void> {
    this.discarded = true;
  }
}

function world() {
  const made: FakeContext[] = [];
  const popups: FakePage[] = [];
  const contexts = new ThrowawayContexts<FakePage, FakeContext>(
    async () => {
      const own = new FakeContext();
      made.push(own);
      return own;
    },
    popup => popups.push(popup),
  );
  return { made, popups, contexts };
}

describe('throwaway contexts', () => {
  it('should keep one context for every page of a key, so a second tab sees the first one’s storage', async () => {
    const { made, contexts } = world();
    const one = await contexts.open('ferret-a');
    const two = await contexts.open('ferret-a');
    should(made).have.length(1);
    should(made[0]?.pages()).eql([one, two]);
  });

  it('should give another key, or no key, a context of its own', async () => {
    const { made, contexts } = world();
    await contexts.open('ferret-a');
    await contexts.open('ferret-b');
    await contexts.open(undefined);
    await contexts.open(undefined);
    should(made).have.length(4);
  });

  it('should keep the context while any page is open, and discard it only with the last one', async () => {
    const { made, contexts } = world();
    const first = await contexts.open('ferret-a');
    await contexts.open('ferret-a');
    const own = made[0] as FakeContext;
    first.closed = true;
    contexts.closed(own);
    should(own.discarded).be.false();
    for (const page of own.pages()) page.closed = true;
    contexts.closed(own);
    should(own.discarded).be.true();
  });

  it('should count a popup as a page of the context, so closing the opener does not take its storage', async () => {
    const { made, popups, contexts } = world();
    const opener = await contexts.open('ferret-a');
    const own = made[0] as FakeContext;
    const popup = own.popup();
    should(popups).eql([popup]);
    opener.closed = true;
    contexts.closed(own);
    should(own.discarded).be.false();
    popup.closed = true;
    contexts.closed(own);
    should(own.discarded).be.true();
  });

  it('should start a fresh context for a key after its last page closed: nothing is carried over', async () => {
    const { made, contexts } = world();
    const page = await contexts.open('ferret-a');
    page.closed = true;
    contexts.closed(made[0] as FakeContext);
    await contexts.open('ferret-a');
    should(made).have.length(2);
    should(made[1]?.discarded).be.false();
  });

  it('should ignore a page of a context it never made (the shared profile, a private helper)', async () => {
    const { contexts } = world();
    const stranger = new FakeContext();
    contexts.closed(stranger);
    should(stranger.discarded).be.false();
  });
});
