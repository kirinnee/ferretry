/**
 * NO WAY OUT OF A BOX THROWS AWAY WORDS THAT WERE SAID. A take that is running (or waiting in review) when its box goes away (a sign pressed,
 * X, Back, another page) closes its microphone at once and lands its words, as the engine gave them, by the keeper the box handed it when the
 * take BEGAN. Only the panel's Cancel and Discard throw words away.
 */
import { describe, expect, it } from 'bun:test';
import { DictationControl } from '../../../app/components/dictation-control.tsx';
import { DEFAULT_STT_SETTINGS } from '../../../app/lib/stt/stt-settings.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { type FakeRecognitionProvider, fakeRecognitionProvider } from '../../support/app/browser-recognition.ts';
import { interact, mount, must } from '../../support/app/dom.ts';

const daemon = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
const settings = { ...DEFAULT_STT_SETTINGS, engine: 'browser' } as const;

const world = (options: { readonly endsOnStop?: boolean; readonly afterDictation?: 'insert' | 'review' } = {}) => {
  const kept: string[] = [];
  const drafts = { text: 'typed before' };
  const rec: FakeRecognitionProvider = fakeRecognitionProvider({ endsOnStop: options.endsOnStop ?? true });
  const box = (
    <div data-item="">
      <DictationControl
        daemon={daemon}
        draft={drafts.text}
        keepWords={words => kept.push(words)}
        onDraftChange={next => {
          drafts.text = next.text;
        }}
        recognition={rec}
        settings={{ ...settings, afterDictation: options.afterDictation ?? 'review' }}
        shortcutHost={null}
        waveformRuntime={() => null}
      />
    </div>
  );
  return { box, drafts, kept, rec };
};
const press = (root: ParentNode, label: string): HTMLButtonElement =>
  must(root.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`), label);
const begun = async (options: Parameters<typeof world>[0] = {}) => {
  const made = world(options);
  const view = await mount(made.box);
  await interact(() =>
    must(view.container.querySelector<HTMLButtonElement>('[data-item] > button[aria-pressed]'), 'mic').click(),
  );
  await interact(() => made.rec.begin());
  return { ...made, view };
};
const later = async (ms: number) => await interact(() => new Promise<void>(resolve => setTimeout(resolve, ms)));

describe('a box that goes while its take runs keeps the words said', () => {
  it('settled words: the microphone closes at once and the words land once, nothing is put in the draft', async () => {
    const { drafts, kept, rec, view } = await begun();
    await interact(() => rec.speak('and some more'));
    await view.unmount();
    await later(20);
    expect(rec.recognition.stops).toBe(1);
    expect(kept).toEqual(['and some more']);
    expect(drafts.text).toBe('typed before');
  });

  it('interim words that never settle are taken as said', async () => {
    const { kept, rec, view } = await begun();
    await interact(() => rec.result([{ text: 'half a phrase', final: false }]));
    await view.unmount();
    await later(20);
    expect(rec.recognition.stops).toBe(1);
    expect(kept).toEqual(['half a phrase']);
  });

  it('while the engine is still working (Stop was pressed): its words land when it answers, once', async () => {
    const { kept, rec, view } = await begun({ endsOnStop: false });
    await interact(() => rec.speak('said before stop'));
    await interact(() => press(view.container, 'Stop').click());
    await view.unmount();
    expect(kept).toEqual([]);
    await interact(() => rec.end());
    await later(20);
    expect(kept).toEqual(['said before stop']);
  });

  it('words that stood ready to read and were not inserted are kept', async () => {
    const { kept, rec, view } = await begun();
    await interact(() => rec.speak('ready to read'));
    await interact(() => press(view.container, 'Stop').click());
    await later(20);
    expect(view.container.querySelector('textarea[aria-label^="Dictated text"]')).not.toBeNull();
    await view.unmount();
    await later(20);
    expect(kept).toEqual(['ready to read']);
  });

  it('an engine that shows nothing while it hears and answers seconds after Stop (Parakeet): the whole answer lands, once', async () => {
    const { kept, rec, view } = await begun({ endsOnStop: false });
    await view.unmount();
    // Everything due inside a few seconds runs (the microphone's second included); the engine has not answered, nothing is landed or given up.
    await interact(() => rec.fireTimers(3_000));
    await later(20);
    expect(kept).toEqual([]);
    await interact(() => rec.speak('the whole answer after stop'));
    await interact(() => rec.end());
    await later(20);
    expect(kept).toEqual(['the whole answer after stop']);
  });

  it('live words so far, then the answer comes later: the ANSWER lands, not the beginning', async () => {
    const { kept, rec, view } = await begun({ endsOnStop: false });
    await interact(() => rec.speak('the beginning'));
    await view.unmount();
    await interact(() => rec.fireTimers(3_000));
    await later(20);
    expect(kept).toEqual([]);
    await interact(() => rec.result([{ text: 'the beginning and the rest of it', final: true }]));
    await interact(() => rec.end());
    await later(20);
    expect(kept).toEqual(['the beginning and the rest of it']);
  });

  it('an engine that never answers: after its limit the words heard so far land and the engine is ended', async () => {
    const { kept, rec, view } = await begun({ endsOnStop: false });
    await interact(() => rec.speak('heard so far'));
    await view.unmount();
    expect(rec.recognition.stops).toBe(1);
    expect(kept).toEqual([]);
    // The engine never answers: the pending timers (its Stop timeout, the guard) run out, and the words heard so far land.
    await interact(() => rec.fireTimers());
    await later(20);
    expect(kept).toEqual(['heard so far']);
  });
});

describe('what still throws words away, and what keeps nothing twice', () => {
  it('the panel’s Cancel throws them away', async () => {
    const { kept, rec, view } = await begun();
    await interact(() => rec.speak('not wanted'));
    await interact(() => press(view.container, 'Cancel').click());
    await view.unmount();
    await later(20);
    expect(kept).toEqual([]);
  });

  it('Discard in the review box throws them away', async () => {
    const { kept, rec, view } = await begun();
    await interact(() => rec.speak('not wanted either'));
    await interact(() => press(view.container, 'Stop').click());
    await later(20);
    await interact(() => press(view.container, 'Discard').click());
    await view.unmount();
    await later(20);
    expect(kept).toEqual([]);
  });

  it('a take that was inserted has nothing to keep', async () => {
    const { drafts, kept, rec, view } = await begun({ afterDictation: 'insert' });
    await interact(() => rec.speak('went in'));
    await interact(() => press(view.container, 'Stop').click());
    await later(20);
    expect(drafts.text).toContain('went in');
    await view.unmount();
    await later(20);
    expect(kept).toEqual([]);
  });

  it('a take with no words keeps nothing, and a box with no keeper ends its take as before', async () => {
    const quiet = await begun();
    await quiet.view.unmount();
    await later(20);
    expect(quiet.kept).toEqual([]);
    const made = world();
    const bare = await mount(
      <DictationControl
        daemon={daemon}
        draft=""
        onDraftChange={() => undefined}
        recognition={made.rec}
        settings={settings}
        shortcutHost={null}
        waveformRuntime={() => null}
      />,
    );
    await interact(() => must(bare.container.querySelector<HTMLButtonElement>('button[aria-pressed]'), 'mic').click());
    await interact(() => made.rec.begin());
    await interact(() => made.rec.speak('lost as before'));
    await bare.unmount();
    expect(made.rec.recognition.aborts).toBe(1);
    expect(made.kept).toEqual([]);
  });
});

describe('the page goes to the background mid-take (a phone locked, another app)', () => {
  it('the take is finished with what was heard, as Stop would: the microphone closes, the words stand in the box, nothing listens again', async () => {
    const { drafts, kept, rec, view } = await begun({ afterDictation: 'insert' });
    await interact(() => rec.speak('said before the lock'));
    await interact(() => rec.hide());
    await later(20);
    expect(rec.recognition.stops).toBe(1);
    expect(rec.recognition.aborts).toBe(0);
    expect(drafts.text).toBe('typed before said before the lock');
    expect(rec.created).toBe(1);
    expect(kept).toEqual([]);
    expect(view.container.querySelector('[data-dictation-panel]')).toBeNull();
    await view.unmount();
  });

  it('with the review box on, the words wait there to be read, and the take is over', async () => {
    const { rec, view } = await begun();
    await interact(() => rec.speak('words for review'));
    await interact(() => rec.hide());
    await later(20);
    expect(rec.recognition.stops).toBe(1);
    expect(view.container.querySelector('textarea[aria-label^="Dictated text"]')).not.toBeNull();
    await view.unmount();
  });

  it('Stop pressed and the page hidden before the engine ends: the take is not dropped, the words stand when it ends', async () => {
    const { rec, view } = await begun({ endsOnStop: false });
    await interact(() => rec.speak('said then stop then lock'));
    await interact(() => press(view.container, 'Stop').click());
    await interact(() => rec.hide());
    expect(rec.recognition.aborts).toBe(0);
    await interact(() => rec.end());
    await later(20);
    expect(view.container.querySelector('textarea[aria-label^="Dictated text"]')).not.toBeNull();
    await view.unmount();
  });
});
