import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, pressKey } from '@ferretry/app/testing';
import { type ProjectInfo, ProjectInfoSchema } from '../../../contract/index.ts';
import { ProjectProvenance } from '../../../app/views/project-provenance.tsx';
import { clickEvent } from './support/client.ts';

const LONG_PATH = '/home/kirin/Workspace/personal/ferretry/.worktrees/vb45';
const LONG_GIT = '/home/kirin/Workspace/personal/ferretry/.git';

const project = (path: string, git?: string): ProjectInfo =>
  ProjectInfoSchema.parse({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'ferretry',
    path,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...(git === undefined ? {} : { git: { commonDirectory: git } }),
  });

const show = async (info: ProjectInfo): Promise<Mounted> => await mount(<ProjectProvenance project={info} />);

/** The value element of one rail fact, found by its term. */
const valueFor = (mounted: Mounted, term: string): HTMLElement => {
  const dt = [...mounted.container.querySelectorAll('dt')].find(node => node.textContent === term);
  return must(dt?.nextElementSibling as HTMLElement | null | undefined, `the ${term} value`);
};

const revealer = (mounted: Mounted, term: string): HTMLButtonElement =>
  must(valueFor(mounted, term).querySelector('button'), `the ${term} reveal control`);

describe('ProjectProvenance long Path / Git folder', () => {
  it('shortens the middle of a long path, keeping the start and the last folder', async () => {
    const mounted = await show(project(LONG_PATH));
    expect(revealer(mounted, 'Path').textContent).toBe('/home/kirin/…/vb45');
    await mounted.unmount();
  });

  it('shortens a long Git folder but keeps the repository name beside .git', async () => {
    const mounted = await show(project('/work/ferretry', LONG_GIT));
    expect(revealer(mounted, 'Git').textContent).toContain('/home/kirin/…/ferretry/.git');
    await mounted.unmount();
  });

  it('leaves a short path exactly as it was, with nothing to press', async () => {
    const mounted = await show(project('/work/ferretry', '/work/ferretry/.git'));
    expect(valueFor(mounted, 'Path').textContent).toBe('/work/ferretry');
    expect(valueFor(mounted, 'Path').querySelector('button')).toBeNull();
    expect(valueFor(mounted, 'Git').textContent).toBe('/work/ferretry/.git');
    expect(valueFor(mounted, 'Git').querySelector('button')).toBeNull();
    await mounted.unmount();
  });

  it('reveals the full path on a tap and folds it back on the next', async () => {
    const mounted = await show(project(LONG_PATH));
    const control = revealer(mounted, 'Path');
    expect(control.getAttribute('aria-expanded')).toBe('false');
    await interact(() => control.dispatchEvent(clickEvent()));
    expect(revealer(mounted, 'Path').textContent).toBe(LONG_PATH);
    expect(revealer(mounted, 'Path').getAttribute('aria-expanded')).toBe('true');
    await interact(() => revealer(mounted, 'Path').dispatchEvent(clickEvent()));
    expect(revealer(mounted, 'Path').textContent).toBe('/home/kirin/…/vb45');
    await mounted.unmount();
  });

  it('reveals the full path from the keyboard: a real, focusable button that Enter and Space press', async () => {
    const mounted = await show(project(LONG_PATH));
    const control = revealer(mounted, 'Path');
    expect(control.tagName).toBe('BUTTON');
    expect(control.getAttribute('type')).toBe('button');
    expect(control.getAttribute('tabindex')).toBeNull();
    await interact(() => control.focus());
    expect(document.activeElement).toBe(control);
    // A button turns Enter / Space into a click natively; the browser does that, happy-dom does not, so the click is
    // dispatched the way the browser would after the key.
    await interact(() => {
      pressKey(control, 'Enter');
      control.dispatchEvent(clickEvent());
    });
    expect(revealer(mounted, 'Path').textContent).toBe(LONG_PATH);
    await mounted.unmount();
  });

  it('names the full path for a screen reader, shortened or not', async () => {
    const mounted = await show(project(LONG_PATH, LONG_GIT));
    expect(revealer(mounted, 'Path').getAttribute('aria-label')).toBe(LONG_PATH);
    expect(revealer(mounted, 'Git').getAttribute('aria-label')).toBe(LONG_GIT);
    await interact(() => revealer(mounted, 'Path').dispatchEvent(clickEvent()));
    expect(revealer(mounted, 'Path').getAttribute('aria-label')).toBe(LONG_PATH);
    await mounted.unmount();
  });

  it('copies the full value while the path is shortened', async () => {
    const mounted = await show(project(LONG_PATH));
    const written: Record<string, string> = {};
    const event = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: {
        setData: (type: string, value: string) => {
          written[type] = value;
        },
      },
    });
    await interact(() => revealer(mounted, 'Path').dispatchEvent(event));
    expect(written['text/plain']).toBe(LONG_PATH);
    expect(event.defaultPrevented).toBe(true);
    await mounted.unmount();
  });

  it('shortens a long path that has exactly one folder to give up, and its .git path too', async () => {
    const mounted = await show(
      project(
        '/home/sam/a-long-intermediate-folder-name/project',
        '/home/sam/a-long-intermediate-folder-name/project/.git',
      ),
    );
    expect(revealer(mounted, 'Path').textContent).toBe('/home/sam/…/project');
    expect(revealer(mounted, 'Git').textContent).toContain('/home/sam/…/project/.git');
    await interact(() => revealer(mounted, 'Path').dispatchEvent(clickEvent()));
    expect(revealer(mounted, 'Path').textContent).toBe('/home/sam/a-long-intermediate-folder-name/project');
    expect(revealer(mounted, 'Path').getAttribute('aria-label')).toBe(
      '/home/sam/a-long-intermediate-folder-name/project',
    );
    await mounted.unmount();
  });

  it('ignores a trailing separator, so the last folder is never the thing that is hidden', async () => {
    const mounted = await show(project(`${LONG_PATH}/`));
    expect(revealer(mounted, 'Path').textContent).toBe('/home/kirin/…/vb45');
    await mounted.unmount();
  });
});
