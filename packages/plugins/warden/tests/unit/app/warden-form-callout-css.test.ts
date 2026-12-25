import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../../../app/features/warden/form/warden-form.css', import.meta.url), 'utf8');

it('a callout directly in the rows keeps its own padding, because its rule comes after the row rules that would take it away', () => {
  const rows = css.indexOf('.fy-wf .fy-wf-rows > * {');
  const first = css.indexOf('.fy-wf .fy-wf-rows > :first-child {');
  const callout = css.indexOf('.fy-wf .fy-wf-rows > .fy-wf-callout {');
  expect(rows).toBeGreaterThan(-1);
  expect(first).toBeGreaterThan(rows);
  expect(callout, 'the callout rule exists and follows both').toBeGreaterThan(first);
  expect(css.slice(callout, css.indexOf('}', callout))).toContain('padding: 8px 12px');
});
