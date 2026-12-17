import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { type ReactNode, Suspense, use, useState } from 'react';
import { provideToShell } from '../../../src/connect/provides.ts';
import {
  PENDING_PROSE_ATTRIBUTE,
  STAGE_PATIENCE_MS,
  useStageShown,
  WorkStage,
} from '../../../src/prose/work-stage.tsx';
import { WorkProse } from '../../../src/prose/work-prose.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { interact, type Mounted, mount } from '../../support/dom.ts';
import { entryOf, manifestOf } from '../shell/frame-fixtures.tsx';

/**
 * A WORK BODY IS NOT SEEN UNTIL ITS PROSE IS FINAL: the stand-in text and the finished document are different heights, so
 * showing the stand-in and then swapping moved everything below it. The body is laid out and read at once, held hidden
 * (never remounted) until no prose inside is pending or the patience runs out.
 */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** A document that is pending until a button says it is read, as Durian's is while the worker reads it. */
function Reading({ done }: { readonly done?: boolean }) {
  const [read, setRead] = useState(done === true);
  return (
    <div>
      <p {...(read ? {} : { [PENDING_PROSE_ATTRIBUTE]: '' })}>the document</p>
      <button onClick={() => setRead(true)} type="button">
        read
      </button>
    </div>
  );
}

const wait = (ms: number): Promise<void> => interact(() => new Promise<void>(done => setTimeout(done, ms)));

describe('WorkStage', () => {
  test('shows a body at once when nothing in it is pending, and passes its class on', async () => {
    view = await mount(
      <WorkStage className="body">
        <Reading done />
      </WorkStage>,
    );
    const body = (view as Mounted).container.firstElementChild as HTMLElement;
    expect(body.className).toBe('body');
    expect(body.style.visibility).toBe('');
    expect(body.hasAttribute('data-work-staged')).toBe(false);
  });

  test('holds a body hidden while its prose is pending, and shows it once the prose is final', async () => {
    view = await mount(
      <WorkStage>
        <Reading />
      </WorkStage>,
    );
    const body = (view as Mounted).container.firstElementChild as HTMLElement;
    // Hidden but laid out: nothing visible moves when the document replaces the stand-in.
    expect(body.style.visibility).toBe('hidden');
    expect(body.getAttribute('aria-busy')).toBe('true');
    expect(body.hasAttribute('data-work-staged')).toBe(true);
    expect(body.textContent).toContain('the document');
    await interact(() => (body.querySelector('button') as HTMLButtonElement).click());
    await wait(10);
    expect(body.style.visibility).toBe('');
    expect(body.hasAttribute('aria-busy')).toBe(false);
  });

  test('shows the body anyway when the prose is still pending after the patience', async () => {
    view = await mount(
      <WorkStage patienceMs={30}>
        <Reading />
      </WorkStage>,
    );
    const body = (view as Mounted).container.firstElementChild as HTMLElement;
    expect(body.style.visibility).toBe('hidden');
    await wait(80);
    expect(body.style.visibility).toBe('');
  });

  test('is held only once: a later pending prose does not hide a body already shown', async () => {
    view = await mount(
      <WorkStage>
        <Reading done />
      </WorkStage>,
    );
    const body = (view as Mounted).container.firstElementChild as HTMLElement;
    const late = document.createElement('p');
    late.setAttribute(PENDING_PROSE_ATTRIBUTE, '');
    body.append(late);
    await wait(10);
    expect(body.style.visibility).toBe('');
  });

  test('has a default patience a worker that never answers cannot stretch', () => {
    expect(STAGE_PATIENCE_MS).toBeLessThanOrEqual(1_500);
  });

  test('is held while Conversation’s view is still loading, and released when it has drawn', async () => {
    let finish: () => void = () => undefined;
    const loading = new Promise<void>(done => {
      finish = done;
    });
    const manifest = manifestOf('conversation', { ui: { screens: [] } });
    const entry = entryOf(
      manifest,
      provideToShell(implementApp(manifest, { build: () => ({}) }), {
        prose: ({ text }) => {
          use(loading);
          return <section data-mark="durian">{text}</section>;
        },
      }),
    );
    const runtime = { surfaces: [entry], standing: () => ({ state: 'allowed' }), subscribe: () => () => undefined };
    const shell = (child: ReactNode) => (
      <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
        <WithViewPlace place={{ daemon: 'd1', machine: 'Durian' } as unknown as ViewPlace}>{child}</WithViewPlace>
      </ShellContext.Provider>
    );
    view = await mount(
      shell(
        <WorkStage>
          <Suspense fallback={null}>
            <WorkProse text="the words" />
          </Suspense>
        </WorkStage>,
      ),
    );
    const body = (view as Mounted).container.firstElementChild as HTMLElement;
    // The plain stand-in is on screen under its pending marker; the body is held.
    expect(body.querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`)).not.toBeNull();
    expect(body.style.visibility).toBe('hidden');
    await interact(async () => {
      finish();
      await loading;
    });
    await wait(20);
    expect(body.querySelector('section[data-mark="durian"]')?.textContent).toBe('the words');
    expect(body.style.visibility).toBe('');
  });
});

describe('useStageShown', () => {
  function Shown() {
    return <output>{String(useStageShown())}</output>;
  }
  const said = (): string => (view as Mounted).container.querySelector('output')?.textContent ?? '';

  test('is true outside any stage and for a body with nothing pending', async () => {
    view = await mount(<Shown />);
    expect(said()).toBe('true');
    await view.render(
      <WorkStage>
        <Reading done />
        <Shown />
      </WorkStage>,
    );
    expect(said()).toBe('true');
  });

  test('is false while the body is held back and true once it is shown', async () => {
    view = await mount(
      <WorkStage>
        <Reading />
        <Shown />
      </WorkStage>,
    );
    expect(said()).toBe('false');
    await interact(() => ((view as Mounted).container.querySelector('button') as HTMLButtonElement).click());
    await wait(10);
    expect(said()).toBe('true');
  });

  test('is true when the patience runs out', async () => {
    view = await mount(
      <WorkStage patienceMs={20}>
        <Reading />
        <Shown />
      </WorkStage>,
    );
    expect(said()).toBe('false');
    await wait(60);
    expect(said()).toBe('true');
  });
});
