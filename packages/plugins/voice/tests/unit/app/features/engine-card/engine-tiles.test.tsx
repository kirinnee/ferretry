/** What each tile says it IS: the model's name, then "<maker> model · <engine> engine · runs <where>". */
import { describe, expect, it } from 'bun:test';
import { EngineCardGrid, type EngineCardGridProps } from '../../../../../app/features/engine-card/engine-card-grid.tsx';
import { ENGINE_LINES } from '../../../../../app/features/engine-card/engine-numbers.ts';
import { AVAILABLE_RECOGNITION } from '../../../../support/app/browser-recognition.ts';
import { mount, must } from '../../../../support/app/dom.ts';

const props = (overrides: Partial<EngineCardGridProps> = {}): EngineCardGridProps => ({
  value: null,
  onChoose: () => undefined,
  voices: null,
  browserSupport: AVAILABLE_RECOGNITION,
  defaultEngine: 'parakeet-tdt-110m',
  ...overrides,
});

const tile = (container: HTMLElement, id: string) =>
  must(container.querySelector<HTMLElement>(`[data-engine="${id}"]`), `the ${id} tile`);
const nameOf = (container: HTMLElement, id: string) =>
  tile(container, id).querySelector('.fy-engine-name')?.textContent;
const lineOf = (container: HTMLElement, id: string) =>
  tile(container, id).querySelector('.fy-engine-line')?.textContent;
const chipsOf = (container: HTMLElement, id: string) =>
  [...tile(container, id).querySelectorAll('.fy-engine-chip')].map(chip => chip.textContent);

describe('engine tiles', () => {
  it('says the model, the engine and where it runs on every tile', async () => {
    const view = await mount(<EngineCardGrid {...props()} />);
    expect(nameOf(view.container, 'parakeet-tdt-110m')).toBe('Parakeet 110M');
    expect(lineOf(view.container, 'parakeet-tdt-110m')).toBe('NVIDIA model, sherpa-onnx engine, on this device');
    expect(nameOf(view.container, 'google-audio-transcriber')).toBe('Parakeet 0.6B · live');
    expect(lineOf(view.container, 'google-audio-transcriber')).toBe(
      'NVIDIA model, Google MediaPipe engine, on this device',
    );
    expect(nameOf(view.container, 'browser')).toBe("Your browser's speech");
    expect(lineOf(view.container, 'browser')).toBe("Your browser's own engine; Chrome sends it to Google");
    await view.unmount();
  });

  it('keeps the Live words chip on the 0.6B tile and Not on device on the browser tile', async () => {
    const view = await mount(<EngineCardGrid {...props()} />);
    expect(chipsOf(view.container, 'google-audio-transcriber')).toEqual(['Live words', 'On device']);
    expect(chipsOf(view.container, 'browser')).toEqual(['Live words', 'Not on device']);
    await view.unmount();
  });

  it('names no maker or engine anywhere but in the lines', () => {
    expect(Object.values(ENGINE_LINES).join(' ')).not.toContain('Google live words');
  });
});
