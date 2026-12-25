/**
 * The sign-in task a ferret asked for stands in a slot panel under whatever the row drew first (a setting task): the chat's own
 * rule for the space between pieces takes only direct children of the transcript, so this task asks for its space itself.
 * The space is measured in a real browser by the conversation plugin's setting-card visual test; this guard holds the rule's source.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../../app/views/ferret-sign-in-panel.css', import.meta.url), 'utf8');

test('the asked-for sign-in task keeps one flow step (8 px) from what stands above it, and the box above the message field is not touched', () => {
  const rule = /\.fy-lg-chat\[data-show-sign-in\]\s*\{([^}]*)\}/u.exec(css);
  expect(rule?.[1]).toMatch(/margin-top:\s*var\(--flow-2\);/u);
  // Only the tasks a ferret asked for carry the attribute: the plain box has none, so it has no such margin.
  expect(css.match(/margin-top/gu)?.length).toBe(1);
});
