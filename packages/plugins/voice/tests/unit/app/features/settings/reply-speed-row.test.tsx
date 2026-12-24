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
function machine(initial: string, options: { refuse?: boolean } = {}) {
  const state = { file: initial, writes: 0 };
  const client = {
    request: async (path: string, schema: { parse: (value: unknown) => unknown }, init?: { body?: string }) => {
      if (path.startsWith('/v1/config/file?')) return schema.parse({ text: state.file, etag: `e${state.writes}` });
      if (options.refuse === true) throw new Error('The machine refused the change.');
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
    expect(slider().max).toBe('1.2');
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
    await slide('1.4');
    expect(readReplySpeed(m.state.file)).toBe(1.4);
    expect(m.state.file).toContain('# mine');
    expect(m.state.file).toContain('provider: elevenlabs # keep');
    expect(shown()).toBe('1.4×');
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
});
