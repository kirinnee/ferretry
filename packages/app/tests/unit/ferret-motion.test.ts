import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ferretMotionCss } from '../../scripts/ferret-motion.ts';

const landing = join(import.meta.dir, '../../public/landing');
const pictures = readdirSync(landing).filter(name => /^f-.*\.svg$/.test(name));

describe('the landing ferrets live inside their own svg', () => {
  test('every picture carries its style, and every part the style names is drawn in that picture', () => {
    expect(pictures.length).toBeGreaterThan(30);
    for (const name of pictures) {
      const svg = readFileSync(join(landing, name), 'utf8');
      const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1];
      expect(style, name).toBeDefined();
      for (const [, part] of (style ?? '').matchAll(/\[data-m="(\w+)"\]\{animation/g))
        expect(svg, `${name}: ${part}`).toContain(`data-m="${part}"`);
      // The ears are their own parts: they twitch as ears.
      expect(style, name).toContain('[data-m="earL"]');
      expect(style, name).toContain('[data-m="earR"]');
    }
  });

  test('only transform and opacity ever animate, and reduced motion stops all of it', () => {
    for (const name of pictures) {
      const style = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(join(landing, name), 'utf8'))?.[1] ?? '';
      const keyframes = [...style.matchAll(/@keyframes \w+\{([\s\S]*?)\}\}/g)].map(match => match[1] ?? '');
      for (const body of keyframes)
        for (const [, property] of body.matchAll(/[{;]\s*([a-z-]+):/g))
          expect(['transform', 'opacity']).toContain(property ?? '');
      expect(style).toContain('@media (prefers-reduced-motion:reduce){*{animation:none!important}}');
    }
  });

  test('each file has its own pace, so two ferrets are never in step', () => {
    const paces = new Set(
      pictures.map(
        name => /\[data-m="earL"\]\{animation:twitch ([\d.]+s)/.exec(readFileSync(join(landing, name), 'utf8'))?.[1],
      ),
    );
    expect(paces.size).toBeGreaterThan(12);
  });

  test('the same file name always gets the same style', () => {
    expect(ferretMotionCss('f-sit-plum.svg', 'sit')).toBe(ferretMotionCss('f-sit-plum.svg', 'sit'));
    expect(ferretMotionCss('f-sit-plum.svg', 'sit')).not.toBe(ferretMotionCss('f-sit-moss.svg', 'sit'));
  });

  test('a shut eye does not blink, and a peeking ferret rises and falls', () => {
    expect(ferretMotionCss('f-sleep-cinnamon.svg', 'sleep')).not.toContain('[data-lid]');
    expect(ferretMotionCss('f-sit.svg', 'sit')).toContain('[data-lid]');
    expect(ferretMotionCss('f-peek-plum.svg', 'peek')).toContain('animation:peek');
  });
});

describe('the picture a touch swaps in', () => {
  const resting = pictures.filter(name => !name.endsWith('-tap.svg'));
  test('every resting picture has a touched twin with the same slow life and one move of its own parts on top', () => {
    expect(resting.length).toBeGreaterThan(15);
    for (const name of resting) {
      const twin = readFileSync(join(landing, name.replace(/\.svg$/, '-tap.svg')), 'utf8');
      const base = readFileSync(join(landing, name), 'utf8');
      expect(twin, name).toMatch(/animation:[^}]*tapEar 0\.9s/);
      expect(base, name).not.toMatch(/animation:[^}]*tapEar/);
      // the pace is the file's own, so the swap does not change the rhythm
      const pace = (svg: string) => /\[data-m="earL"\]\{animation:twitch ([\d.]+s)/.exec(svg)?.[1];
      expect(pace(twin), name).toBe(pace(base));
    }
  });

  test('a touch moves the ears, an eye and a free paw, never the whole body', () => {
    const touched = (name: string, pose: 'wave' | 'cheer' | 'sit') => ferretMotionCss(name, pose, true);
    expect(touched('f-sit.svg', 'sit')).toMatch(/animation:[^}]*tapEar 0\.9s/);
    expect(touched('f-sit.svg', 'sit')).toMatch(/animation:[^}]*tapBlink 1\.1s/);
    expect(touched('f-wave.svg', 'wave')).toMatch(/animation:[^}]*tapWave 1\.6s/);
    expect(touched('f-cheer.svg', 'cheer')).toMatch(/animation:[^}]*tapCheerR 1\.2s/);
    for (const pose of ['wave', 'cheer', 'sit'] as const) {
      const css = touched(`f-${pose}.svg`, pose);
      expect(css, pose).not.toMatch(/\[data-m="all"\]\{[^}]*tap/);
      expect(css, pose).not.toMatch(/\[data-m="body"\]\{[^}]*tap/);
    }
  });

  test('a cheering ferret no longer jumps by itself', () => {
    expect(ferretMotionCss('f-cheer.svg', 'cheer')).not.toMatch(/\[data-m="all"\]\{[^}]*hop/);
    expect(ferretMotionCss('f-cheer.svg', 'cheer')).toContain('[data-m="armR"]');
  });
});
