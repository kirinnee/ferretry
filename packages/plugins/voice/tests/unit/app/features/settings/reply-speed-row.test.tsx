import { afterEach, describe, expect, test } from 'bun:test';
import { ReplySpeedRow } from '../../../../../app/features/settings/reply-speed-row.tsx';
import type { VoiceEngineClient } from '../../../../../app/features/settings/voice-engine-api.ts';
import { readReplySpeed } from '../../../../../app/lib/reply-speed-config.ts';
import { interact, type Mounted, mount, typeInto } from '../../../../support/app/dom.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const FILE = '# mine\nreplyVoice:\n  provider: elevenlabs # keep\n';

/** A machine that keeps one voice.yaml. */
function machine(initial: string, options: { refuse?: boolean; hold?: Promise<void> } = {}) {
  const state = { file: initial, writes: 0 };
  const client = {
    request: async (path: string, schema: { parse: (value: unknown) => unknown }, init?: { body?: string }) => {
      if (path.startsWith('/v1/config/file?')) return schema.parse({ text: state.file, etag: `e${state.writes}` });
      if (options.refuse === true) throw new Error('The machine refused the change.');
      if (options.hold !== undefined && state.writes === 0) await options.hold; // the first write waits
      state.file = (JSON.parse(init?.body ?? '{}') as { text: string }).text;
      state.writes += 1;
      return schema.parse({ outcome: 'applied' });
    },
    onFileChanged: () => () => undefined,
  } as unknown as VoiceEngineClient;
  return { state, client };
}
const idle = async (): Promise<void> => {
  for (let step = 0; step < 6; step += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};
const slider = () => mounted?.container.querySelector('input[type="range"]') as HTMLInputElement;
const shown = () => mounted?.container.querySelector('output')?.textContent;
/** Moves the slider and lets it go, as a finger does. */
const slide = async (value: string): Promise<void> => {
  await typeInto(slider(), value);
  await interact(() => slider().dispatchEvent(new Event('pointerup', { bubbles: true })));
  await idle();
};

describe("Settings › Voice mode › Computer's voice", () => {
  test('shows Normal when the file says nothing, and what it says when it does', async () => {
    mounted = await mount(<ReplySpeedRow client={machine(FILE).client} />);
    await idle();
    expect(mounted.container.textContent).toContain("Computer's voice");
    expect(shown()).toBe('Normal');
    expect(slider().min).toBe('0.8');
    expect(slider().max).toBe('4');
    expect(slider().step).toBe('0.1');
    await mounted.unmount();
    mounted = await mount(<ReplySpeedRow client={machine('replyVoice:\n  speed: 1.1\n').client} />);
    await idle();
    expect(shown()).toBe('1.1×');
    expect(slider().value).toBe('1.1');
  });

  test('a move is saved in the machine’s file next to the owner’s own lines, and Normal takes the key away again', async () => {
    const m = machine(FILE);
    mounted = await mount(<ReplySpeedRow client={m.client} />);
    await idle();
    await slide('1.2');
    expect(readReplySpeed(m.state.file)).toBe(1.2);
    expect(m.state.file).toContain('# mine');
    expect(m.state.file).toContain('provider: elevenlabs # keep');
    expect(shown()).toBe('1.2×');
    await slide('1');
    expect(m.state.file).not.toContain('speed');
    expect(shown()).toBe('Normal');
  });

  test('nothing can be moved before the file was read; a refused save says why', async () => {
    mounted = await mount(<ReplySpeedRow client={null} />);
    expect(slider().disabled).toBe(true);
    await mounted.unmount();
    const m = machine('', { refuse: true });
    mounted = await mount(<ReplySpeedRow client={m.client} />);
    await idle();
    await slide('1.3');
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain('The machine refused the change.');
    expect(shown()).toBe('Normal');
  });

  test('on the slow engine nothing above Normal is offered, with the reason in one line', async () => {
    mounted = await mount(<ReplySpeedRow client={machine('').client} slowEngine />);
    await idle();
    expect(slider().max).toBe('1');
    expect(mounted.container.textContent).toContain('Normal or slower');
    expect(mounted.container.textContent).toContain('slow engine');
  });

  test('while ElevenLabs speaks the line is off and says so', async () => {
    mounted = await mount(<ReplySpeedRow client={machine('').client} elevenlabs />);
    await idle();
    expect(slider().disabled).toBe(true);
    expect(mounted.container.textContent).toContain('Not used by ElevenLabs');
  });

  test('two steps on the keyboard are both saved, the slider is never disabled while a save runs and keeps the focus', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => {
      release = resolve;
    });
    const m = machine(FILE, { hold });
    mounted = await mount(<ReplySpeedRow client={m.client} />);
    await idle();
    slider().focus();
    await typeInto(slider(), '1.1');
    await interact(() => slider().dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight' })));
    await idle();
    // The first step is still being written: the slider stays usable and focused.
    expect(slider().disabled).toBe(false);
    expect(document.activeElement).toBe(slider());
    await typeInto(slider(), '1.2');
    await interact(() => slider().dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowRight' })));
    release();
    await idle();
    expect(readReplySpeed(m.state.file)).toBe(1.2);
    expect(m.state.writes).toBe(2);
    expect(slider().disabled).toBe(false);
    expect(document.activeElement).toBe(slider());
    expect(shown()).toBe('1.2×');
  });

  test('a finger still moving when a save ends keeps its place, and letting go saves the new value', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => {
      release = resolve;
    });
    const m = machine(FILE, { hold });
    mounted = await mount(<ReplySpeedRow client={m.client} />);
    await idle();
    await typeInto(slider(), '1.1');
    await interact(() => slider().dispatchEvent(new Event('pointerup', { bubbles: true })));
    await idle();
    // The first save is held; the finger moves on to 1.2 without letting go.
    await typeInto(slider(), '1.2');
    release();
    await idle();
    expect(shown()).toBe('1.2×');
    expect(slider().value).toBe('1.2');
    await interact(() => slider().dispatchEvent(new Event('pointerup', { bubbles: true })));
    await idle();
    expect(readReplySpeed(m.state.file)).toBe(1.2);
    expect(m.state.writes).toBe(2);
  });

  test('on the slow engine a file that says more than is offered shows where it stands and can be pulled down to the end', async () => {
    const m = machine('replyVoice:\n  speed: 1.5\n');
    mounted = await mount(<ReplySpeedRow client={m.client} slowEngine />);
    await idle();
    expect(slider().max).toBe('1.5');
    expect(slider().value).toBe('1.5');
    expect(shown()).toBe('1.5×');
    await slide('1');
    expect(m.state.file).not.toContain('speed');
    expect(slider().max).toBe('1');
  });

  test('up to four times is saved, and a computer that cannot keep up says how fast it speaks instead', async () => {
    const m = machine('replyVoice:\n  speed: 4\n');
    mounted = await mount(<ReplySpeedRow client={m.client} keepsUpTo={2.1} />);
    await idle();
    const note = () => mounted?.container.querySelector('[data-voice-speed-keeps-up]')?.textContent;
    expect(shown()).toBe('4.0×');
    expect(note()).toBe('This computer keeps up to 2.1× without holes, so it speaks at that.');
    await slide('2');
    expect(readReplySpeed(m.state.file)).toBe(2);
    expect(note()).toBeUndefined();
  });

  test('the limit is not said where the computer’s voice is not heard', async () => {
    for (const quiet of [{ elevenlabs: true }, { onDevice: true }, { slowEngine: true }]) {
      mounted = await mount(
        <ReplySpeedRow client={machine('replyVoice:\n  speed: 4\n').client} keepsUpTo={2.1} {...quiet} />,
      );
      await idle();
      expect(mounted.container.querySelector('[data-voice-speed-keeps-up]')).toBeNull();
      await mounted.unmount();
    }
    mounted = null;
  });

  test('the words name the end of what is offered, on the slow engine too', async () => {
    // The explanation is behind the (i): open it, then read the words themselves.
    const words = async (): Promise<string> => {
      for (const info of mounted?.container.querySelectorAll<HTMLButtonElement>('[data-setting-info]') ?? [])
        if (info.getAttribute('aria-expanded') !== 'true') await interact(() => info.click());
      return mounted?.container.querySelector('[data-setting-explanation]')?.textContent ?? '';
    };
    mounted = await mount(<ReplySpeedRow client={machine('').client} />);
    await idle();
    expect(await words()).toContain('from 0.8 to 4.0 times');
    expect(slider().max).toBe('4');
    await mounted.unmount();
    mounted = await mount(<ReplySpeedRow client={machine('').client} slowEngine />);
    await idle();
    expect(await words()).toContain('from 0.8 to 1.0 times');
    expect(mounted.container.querySelector('[data-voice-speed-slow-engine]')).not.toBeNull();
    expect(slider().max).toBe('1');
  });

  test('while this device reads the replies itself the line is off and says so', async () => {
    mounted = await mount(<ReplySpeedRow client={machine('').client} onDevice />);
    await idle();
    expect(slider().disabled).toBe(true);
    expect(mounted.container.textContent).toContain('Not used while this device reads replies');
  });
});
