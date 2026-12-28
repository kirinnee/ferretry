import { afterEach, describe, expect, it } from 'bun:test';
import { installManualClock, type ManualClock } from '../../../src/testing/manual-clock.ts';
import { pageSays } from '../../../src/testing/page-says.ts';
import { forgetPageLines, noteFerretName, PAGE_ANSWER_MS, pageLines } from '../../../src/ui/page-line-store.ts';
import { PageStripPlace } from '../../../src/shell/page-strip.tsx';
import { Dialog } from '../../../src/ui/dialog.tsx';
import { PageLines } from '../../../src/ui/page-lines.tsx';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';

let mounted: Mounted | undefined;
let clock: ManualClock | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  clock?.restore();
  clock = undefined;
  forgetPageLines();
});

const stop = { daemon: 'dm1', ferret: 'a1', act: 'stop' };
const region = (): HTMLElement => must(document.body.querySelector<HTMLElement>('[data-page-lines]'), 'the region');
const drawn = (): (string | null)[] =>
  [...region().querySelectorAll('[data-page-line-words]')].map(words => words.textContent);

describe('what the page says', () => {
  it('is an empty polite region at rest, and a refusal in it is an alert that names the ferret and leads to it', async () => {
    mounted = await mount(<PageLines />);
    expect(region().getAttribute('aria-live')).toBe('polite');
    expect(drawn()).toEqual([]);
    await interact(() =>
      pageLines.say(stop, { kind: 'refused', name: 'zoe', says: ' was not stopped: only the owner may.' }),
    );
    const line = must(region().querySelector('[role="alert"]'), 'the alert');
    expect(drawn()).toEqual(['zoe was not stopped: only the owner may.']);
    expect(line.querySelector('a')?.getAttribute('href')).toBe('/d/dm1/ferrets/a1/chat');
  });

  it('keeps a refusal until it is dismissed, and lets an answer leave by itself', async () => {
    clock = installManualClock();
    mounted = await mount(<PageLines />);
    await interact(() => {
      pageLines.say(stop, { kind: 'refused', says: ' was not stopped: no.' });
      pageLines.say({ ...stop, act: 'pack-mode' }, { kind: 'answer', says: ': Pack mode is off.' });
    });
    await interact(() => clock?.advance(PAGE_ANSWER_MS - 1));
    expect(drawn()).toEqual(['A ferret: Pack mode is off.', 'A ferret was not stopped: no.']);
    await interact(() => clock?.advance(PAGE_ANSWER_MS * 100));
    expect(drawn()).toEqual(['A ferret was not stopped: no.']);
    await interact(() => must(region().querySelector<HTMLElement>('[aria-label="Dismiss"]'), 'Dismiss').click());
    expect(drawn()).toEqual([]);
  });

  it('holds one button that leaves the line where it is, and leaves by its own time', async () => {
    clock = installManualClock();
    let pressed = 0;
    mounted = await mount(<PageLines />);
    await interact(() =>
      pageLines.say(
        { daemon: 'dm1', act: 'close' },
        { kind: 'answer', says: 'Closed.', leavesAfterMs: 500, press: { label: 'Undo', run: () => (pressed += 1) } },
      ),
    );
    const undo = must(region().querySelector<HTMLElement>('[data-page-line-press]'), 'the button');
    expect(undo.textContent).toBe('Undo');
    await interact(() => undo.click());
    expect(pressed).toBe(1);
    await interact(() => clock?.advance(499));
    expect(drawn()).toEqual(['Closed.']);
    await interact(() => clock?.advance(1));
    expect(drawn()).toEqual([]);
  });

  it('stands at the foot of the page that offers a place there, is still read out, and does not start again when it moves', async () => {
    clock = installManualClock();
    const act = { daemon: 'dm1', act: 'close' };
    const words = { kind: 'answer', says: 'Closed.', at: 'foot', leavesAfterMs: 500 } as const;
    const at = (place: string | null) => (
      <>
        <PageLines />
        {place === null ? null : <PageStripPlace key={place} />}
      </>
    );
    const view = await mount(at('one'));
    mounted = view;
    const foot = () =>
      [...document.querySelectorAll('[data-page-strip] [data-page-line-words]')].map(each => each.textContent);
    await interact(() => pageLines.say(act, words));
    expect(foot()).toEqual(['Closed.']);
    // Nothing is drawn under the title; the region there says it to a screen reader, whose line it is with it.
    expect(drawn()).toEqual([]);
    expect(region().querySelector('.sr-only')?.textContent).toBe('Closed.');
    await interact(() => pageLines.say(stop, { kind: 'answer', name: 'zoe', says: ' stopped.', at: 'foot' }));
    expect(region().querySelector('.sr-only')?.textContent).toBe('zoe stopped.');
    await interact(() => pageLines.drop(stop));
    // Any other line keeps its place under the title.
    await interact(() => pageLines.say(stop, { kind: 'refused', name: 'zoe', says: ' was not stopped: no.' }));
    expect(drawn()).toEqual(['zoe was not stopped: no.']);
    await interact(() => clock?.advance(400));
    await view.render(at('two'));
    expect(foot()).toEqual(['Closed.']);
    await interact(() => clock?.advance(100));
    expect(foot()).toEqual([]);
    // With no place it stands where every line does.
    await view.render(at(null));
    await interact(() => pageLines.say(act, words));
    expect(drawn()).toEqual(['Closed.', 'zoe was not stopped: no.']);
  });

  it('has one line for one act on one ferret, the newest on top', async () => {
    mounted = await mount(<PageLines />);
    await interact(() => {
      pageLines.say(stop, { kind: 'refused', name: 'zoe', says: ' first' });
      pageLines.say({ ...stop, ferret: 'b2' }, { kind: 'refused', name: 'hadi', says: ' other' });
      pageLines.say(stop, { kind: 'refused', name: 'zoe', says: ' second' });
    });
    expect(drawn()).toEqual(['zoe second', 'hadi other']);
    await interact(() => pageLines.drop(stop));
    expect(drawn()).toEqual(['hadi other']);
  });

  it('an answer that waits stays, and only a person’s Dismiss is told to the one who asked', async () => {
    clock = installManualClock();
    let dismissed = 0;
    const words = {
      kind: 'answer',
      says: '2 ferrets restarted now.',
      stays: true,
      onDismiss: () => (dismissed += 1),
    } as const;
    mounted = await mount(<PageLines />);
    const about = { daemon: 'dm1', act: 'restart-outdated' };
    await interact(() => pageLines.say(about, words));
    await interact(() => clock?.advance(PAGE_ANSWER_MS * 100));
    expect(drawn()).toEqual(['2 ferrets restarted now.']);
    expect(region().querySelector('a')).toBeNull();
    await interact(() => pageLines.say(about, words));
    expect(dismissed).toBe(0);
    await interact(() => must(region().querySelector<HTMLElement>('[aria-label="Dismiss"]'), 'Dismiss').click());
    expect([dismissed, drawn()]).toEqual([1, []]);
  });

  it('names a ferret by the name last read for it on that machine, and folds the daemon’s detail away', async () => {
    noteFerretName('dm1', 'a1', 'zoe');
    pageLines.say(stop, { kind: 'refused', says: ' was not stopped: no.', detail: 'pane busy' });
    pageLines.say({ ...stop, daemon: 'dm2' }, { kind: 'refused', says: ' was not stopped: no.' });
    expect(pageSays()).toEqual(['A ferret was not stopped: no.', 'zoe was not stopped: no.']);
    mounted = await mount(<PageLines />);
    expect(region().querySelector('details pre')?.textContent).toBe('pane busy');
  });

  it('stays readable and dismissible over an open dialog, which makes the rest of the page inert', async () => {
    mounted = await mount(
      <>
        <PageLines />
        <Dialog onClose={() => undefined} open title="A question">
          words
        </Dialog>
      </>,
    );
    expect(document.querySelector('[inert]')).not.toBeNull();
    await interact(() => pageLines.say(stop, { kind: 'refused', says: ' was not stopped: no.' }));
    expect(region().closest('[inert]')).toBeNull();
  });

  it('says which machine a line is about unless it is the one on screen, and forgets a machine that is gone', async () => {
    const places: Record<string, string | null> = { dm1: null, dm2: 'big-box' };
    for (const daemon of ['dm1', 'dm2', 'dm3'])
      pageLines.say({ ...stop, daemon }, { kind: 'refused', name: 'zoe', says: ' was not stopped: no.' });
    mounted = await mount(<PageLines whereIs={daemon => places[daemon]} />);
    expect(drawn()).toEqual(['On big-box: zoe was not stopped: no.', 'zoe was not stopped: no.']);
    expect(pageSays()).toHaveLength(2);
  });

  it('draws the name without a link when the machine is not known', async () => {
    pageLines.say({ ...stop, daemon: undefined }, { kind: 'refused', name: 'zoe', says: ' was not stopped: no.' });
    mounted = await mount(<PageLines />);
    expect(region().querySelector('a')).toBeNull();
    expect(region().querySelector('strong')?.textContent).toBe('zoe');
  });
});
