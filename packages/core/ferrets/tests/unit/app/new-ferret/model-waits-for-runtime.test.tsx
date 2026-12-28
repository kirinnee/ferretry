import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { run } from '../support/react.ts';
import { type Harness, page } from './page-support.tsx';

beforeEach(() => {
  ensureDom();
  localStorage.clear();
});
afterEach(() => localStorage.clear());

const box = (h: Harness, field: string) => {
  const found = h.view.root.findAll(
    node => typeof node.type === 'string' && node.props.id === `fy-new-ferret-${field}`,
  )[0];
  if (found === undefined) throw new Error(`no ${field} box`);
  return found;
};

describe('New ferret: the Model box before a runtime is chosen', () => {
  it('says why it waits, in itself, and takes no words; a runtime makes it ready, with its own hint back', () => {
    const h = page({ props: { entry: 'e1' } });
    expect(box(h, 'model').props.disabled).toBe(true);
    expect(box(h, 'model').props.placeholder).toBe('Choose a runtime first');
    expect(JSON.stringify(h.view.toJSON())).not.toContain('Leave it empty for the default.');
    run(() => box(h, 'runtime').props.onChange({ target: { value: 'claude-a' } }));
    expect(box(h, 'model').props.disabled).toBe(false);
    expect(box(h, 'model').props.placeholder).not.toBe('Choose a runtime first');
    h.view.unmount();
  });
});
