import { describe, expect, it } from 'bun:test';
import { PAGE_FENCES, pageRefusesBlock } from '../../../../app/render/page-fences.ts';
import { FY_RENDER_FENCE_ATTRIBUTE, parseFyRender } from '../../../../app/render/fy-render.ts';

/**
 * THE DOOR A PAGE IS LENT (`render/page-fences.ts`): which `fy-render` blocks a topic or agenda tab draws, and which stay code.
 * A block is `type`, `alt`, a `---` line and its payload; media blocks name their bytes with `src:` and carry no payload.
 */
const block = (...lines: readonly string[]): string => lines.join('\n');
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10"><rect width="10" height="10"/></svg>';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const DRAWN = {
  mermaid: block('type: mermaid', 'alt: A flow', '---', 'flowchart TB', '  A --> B'),
  chart: block('type: chart', 'alt: Costs', '---', '{kind: bar, x: [Mon, Tue], series: [{name: Cost, data: [2, 3]}]}'),
  svg: block('type: svg', 'alt: A square', '---', SVG),
  'inline image': block('type: image', 'alt: A dot', 'mime: image/png', '---', PNG),
  'static html': block('type: html', 'alt: A note', '---', '<p>Hello</p>'),
} as const;

const REFUSED = {
  'an https picture': block('type: image', 'alt: A tracker', 'src: https://example.com/p.png', '---'),
  'a media file': block('type: video', 'alt: A recording', 'src: media:run.mp4', '---'),
  'a workspace file': block('type: pdf', 'alt: A report', 'src: @docs/report.pdf', '---'),
  'a map': block('type: map', 'alt: A place', '---', '{center: [52.5, 13.4], zoom: 10}'),
  'html that runs script': block('type: html', 'alt: A toy', '---', '<button onclick="1">x</button><script>1</script>'),
  'a task pointer': block('type: task', 'alt: A task', '---', '&F12'),
} as const;

const parsed = (body: string) => {
  const result = parseFyRender(body);
  if (!result.ok) throw new Error(`the sample does not parse: ${result.reason}`);
  return result.block;
};

/** The fence node the reader makes for a body (the one shape a door reads). */
const fence = (body: string) =>
  ({
    children: [
      {
        type: 'element',
        tagName: 'code',
        properties: { [FY_RENDER_FENCE_ATTRIBUTE]: 'true' },
        children: [{ type: 'text', value: `${body}\n` }],
      },
    ],
  }) as never;

describe('what a page draws', () => {
  for (const [name, body] of Object.entries(DRAWN)) {
    it(`draws ${name}`, () => {
      expect(pageRefusesBlock(parsed(body))).toBe(false);
      expect(PAGE_FENCES.draw({ node: fence(body), onTaskOpen: undefined })).not.toBeNull();
    });
  }

  for (const [name, body] of Object.entries(REFUSED)) {
    it(`leaves ${name} as code`, () => {
      expect(pageRefusesBlock(parsed(body))).toBe(true);
      expect(PAGE_FENCES.draw({ node: fence(body), onTaskOpen: undefined })).toBeNull();
    });
  }

  it('leaves a body that is no block as code, never a hole', () => {
    expect(PAGE_FENCES.draw({ node: fence('type: nothing'), onTaskOpen: undefined })).toBeNull();
    expect(PAGE_FENCES.draw({ node: undefined, onTaskOpen: undefined })).toBeNull();
  });
});
