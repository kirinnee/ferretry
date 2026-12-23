import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { generated } from '../../../src/generated/surfaces.ts';
import { planFrame, viewsOf } from '../../../src/layout/engine.ts';
import { DEFAULT_LAYOUT, resolveLayout } from '../../../src/layout/layout.ts';
import { Icon, navIconName } from '../../../src/shell/icons.tsx';

/** The places the default layout puts in the bar, with the icon each declares, from the real compiled manifests. */
const bar = planFrame(resolveLayout(DEFAULT_LAYOUT, 'phone'), viewsOf(generated.surfaces)).nav.entries.map(entry => ({
  place: entry.kind === 'shell' ? entry.item : `${entry.screen.plugin}.${entry.screen.id}`,
  icon: navIconName(entry),
}));

describe('the icons of the places in the bar', () => {
  test('every place draws one, and no two places share one', () => {
    expect(bar.length).toBeGreaterThan(3);
    for (const { place, icon } of bar) expect(renderToStaticMarkup(<Icon name={icon} />), place).toContain('<svg');
    const byIcon = new Map<string, string[]>();
    for (const { place, icon } of bar) byIcon.set(icon ?? '', [...(byIcon.get(icon ?? '') ?? []), place]);
    expect([...byIcon.values()].filter(places => places.length > 1)).toEqual([]);
  });
});
