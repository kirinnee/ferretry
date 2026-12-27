/** NO THICK BAR AT THE LEFT of a card (the owner's order, point 117): a decoration is a border all round or a ground, never a stripe on one side. */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (path: string): string => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
const THICK_LEFT = /border-(?:left|inline-start)\s*:\s*(?:[3-9]|\d{2,})px\b/;

describe('no thick left edge', () => {
  it.each([
    'plugins/agenda/app/features/agenda/ask-page.css',
    'plugins/topics/app/features/topic-page.css',
    'plugins/claude-code/app/views/prompt-cards.css',
    'plugins/usage/app/features/context/context.css',
  ])('%s draws no stripe on one side', path => {
    expect(read(path)).not.toMatch(THICK_LEFT);
  });

  it('the side list of ferrets that need you, and the open one, have no 5 px layer at the left (the warm ground, the sign and the heading say it)', () => {
    const css = read('app/src/theme/packs/style/paint/style.css');
    expect(css).not.toMatch(/background-size:\s*\n?\s*5px 100%/);
    expect(css).not.toMatch(/5px 80%/);
    expect(css).not.toMatch(/12px 80%/);
    expect(css).not.toMatch(/var\(--warn\) 5px/);
  });

  it('a server inside a permission card has a border all round', () => {
    const css = read('plugins/claude-code/app/views/prompt-cards.css');
    expect(css).toMatch(/\.fy-prompt-card__server \{[^}]*border: var\(--stroke\) solid var\(--card-border\)/);
  });
});
