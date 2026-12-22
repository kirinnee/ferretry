/**
 * THE PERMISSIONS PAGE UNDER THE REAL FRAME ("How much may ferrets do alone?"): a person answers. The frame draws no "Skip for now"
 * on it (Back stays, and every other page keeps its skip), the footer's Next is off until a choice is made, and the three ways out
 * keep nobody stuck: no file can be read or written, a save held for the owner, a failed read with its Try again.
 * The page is the real `PermissionsPage` over quick answers, in the real `FlowPage` and `StepPageFrame`.
 */
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { canSkip } from '../../../app/features/setup-flow/flow-model.ts';
import { coveredBy } from '../../../app/features/permissions/permissions-model.ts';
import {
  PermissionsPage,
  type PermissionsFiles,
  type ReadFile,
} from '../../../app/features/permissions/permissions-page.tsx';
import { FlowPage, type FlowPageProps } from '../../../app/features/setup-flow/page-frame.tsx';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const BOTH = coveredBy(['claude-code', 'codex']);

const file = (text: string): ReadFile => ({
  text,
  etag: 'e1',
  where: '/fy/config/harness.yaml',
  withheld: false,
  pending: false,
});

const wait = (ms: number): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const q = <T extends Element>(selector: string): T | null => view?.container.querySelector<T>(selector) ?? null;
const next = (): HTMLButtonElement => must(q<HTMLButtonElement>('[data-step-next]'), 'the main button');

const open = async (key: string, files: PermissionsFiles, onNext = () => undefined) => {
  const props: FlowPageProps = {
    step: {
      key,
      plugin: 'onboarding',
      id: key.split('.')[1] ?? '',
      title: 'How much may ferrets do alone?',
      phase: 'daemon',
      order: 6,
      appliesTo: [],
      onlyOn: [],
      stepHost: true,
    },
    daemon: 'fy_daemon_a',
    progress: { segments: [{ id: key, label: 'This machine' }], current: key, step: 1, of: 1, pages: true },
    direction: 'forward',
    canBack: true,
    segment: () => ({}),
    remember: () => undefined,
    onDone: () => undefined,
    onSkip: () => undefined,
    onNotNeeded: () => undefined,
    onNext,
    onBack: () => undefined,
    onLater: () => undefined,
    render: host => <PermissionsPage step={host} harnesses={BOTH} files={files} />,
  };
  view = await mount(<FlowPage {...props} />);
  await wait(300);
};

const quick = (texts: Record<string, ReadFile> = {}, outcome: 'applied' | 'held' = 'applied'): PermissionsFiles => ({
  read: async name => texts[name] ?? file(''),
  write: async () => outcome,
});

describe('Permissions under the real frame', () => {
  it('has no "Skip for now" and keeps Back; any other page keeps its skip', async () => {
    expect(canSkip('onboarding.permissions')).toBe(false);
    expect(canSkip('onboarding.agents')).toBe(true);
    await open('onboarding.permissions', quick());
    expect(q('[data-flow-later]')).toBeNull();
    expect(q('[data-step-back]')).not.toBeNull();
    await view?.unmount();
    await open('onboarding.agents', quick());
    expect(q('[data-flow-later]')).not.toBeNull();
  });

  it('Next is off until a choice is made, then on', async () => {
    await open('onboarding.permissions', quick());
    expect(next().disabled).toBe(true);
    await interact(async () => must(q<HTMLInputElement>('input[value="auto"]'), 'Keep within limits').click());
    expect(next().disabled).toBe(false);
  });

  it('Next is on when no file can be read or written', async () => {
    await open(
      'onboarding.permissions',
      quick({
        'harness-claude-code.yaml': file('permissionMode: yolo\n'),
        'harness-codex.yaml': file('permissionMode: yolo\n'),
      }),
    );
    expect(next().disabled).toBe(false);
    expect(q('[data-permissions-unknown]')).not.toBeNull();
  });

  it('after a held save the pick stays, the shared words show, Next stays on and the next Next goes on', async () => {
    let went = 0;
    await open('onboarding.permissions', quick({}, 'held'), () => {
      went += 1;
    });
    await interact(async () => must(q<HTMLInputElement>('input[value="skip"]'), 'act').click());
    // "Skip" equals what the empty files mean, so nothing is written: choose the other way, which writes and is held.
    await interact(async () => must(q<HTMLInputElement>('input[value="auto"]'), 'limits').click());
    await wait(850);
    await interact(async () => next().dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
    await wait(200);
    expect(went).toBe(0);
    expect(q('[data-flow-commit-error]'), 'a held save is no error').toBeNull();
    expect(q('[data-flow-held]')?.textContent).toBe(
      `${HELD_SAVE_WORDS} Next goes on; until then your ferrets keep the limits they had.`,
    );
    expect(q<HTMLInputElement>('input[value="auto"]')?.checked).toBe(true);
    expect(next().disabled).toBe(false);
    await interact(async () => next().dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
    await wait(200);
    expect(went).toBe(1);
  });
});
