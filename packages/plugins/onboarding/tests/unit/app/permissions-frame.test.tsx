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

const file = (text: string, extra: Partial<ReadFile> = {}): ReadFile => ({
  text,
  etag: 'e1',
  where: '/fy/config/harness.yaml',
  withheld: false,
  pending: false,
  invalid: false,
  ...extra,
});

/** Waits in short real steps (the unit guard refuses a long wait) until `done` is true, at most 1.5 s. */
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 150 && !done(); i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
};
const q = <T extends Element>(selector: string): T | null => view?.container.querySelector<T>(selector) ?? null;
const next = (): HTMLButtonElement => must(q<HTMLButtonElement>('[data-step-next]'), 'the main button');

const open = async (
  key: string,
  files: PermissionsFiles,
  on: { onNext?: () => void; onLater?: () => void; silent?: boolean } = {},
) => {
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
    onNext: on.onNext ?? (() => undefined),
    ...(on.silent === true ? { silenceMs: 40 } : {}),
    onBack: () => undefined,
    onLater: on.onLater ?? (() => undefined),
    render: host =>
      on.silent === true ? <p>never ready</p> : <PermissionsPage step={host} harnesses={BOTH} files={files} />,
  };
  view = await mount(<FlowPage {...props} />);
  await until(() => q('[data-flow-page][data-ready]') !== null || q('[data-flow-skip]') !== null);
};

const quick = (texts: Record<string, ReadFile> = {}, outcome: 'applied' | 'held' = 'applied'): PermissionsFiles => ({
  read: async name => texts[name] ?? file(''),
  // Like the daemon: an applied write is the file now; a held one leaves the file waiting for the owner.
  write: async (name, text, etag) => {
    texts[name] =
      outcome === 'held'
        ? file(texts[name]?.text ?? '', { pending: true, etag: `${etag}+` })
        : file(text, { etag: `${etag}+` });
    return outcome;
  },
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

  it('after a held save the note is quiet (not an error), the pick stays, and the next Next leaves it LATER, never done', async () => {
    let went = 0;
    let later = 0;
    await open('onboarding.permissions', quick({}, 'held'), {
      onNext: () => {
        went += 1;
      },
      onLater: () => {
        later += 1;
      },
    });
    await interact(async () => must(q<HTMLInputElement>('input[value="auto"]'), 'limits').click());
    await interact(async () => next().dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
    await until(() => q('[data-flow-held]') !== null);
    expect(went).toBe(0);
    expect(later).toBe(0);
    expect(q('[data-flow-commit-error]'), 'a held save is no error').toBeNull();
    expect(q('[data-flow-held]')?.textContent).toContain(HELD_SAVE_WORDS);
    expect(q('[data-flow-held]')?.textContent).toContain('Next goes on; until then nothing changes for your ferrets.');
    expect(q<HTMLInputElement>('input[value="auto"]')?.checked).toBe(true);
    expect(next().disabled).toBe(false);
    await interact(async () => next().dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
    await until(() => later === 1);
    expect(later).toBe(1);
    expect(went).toBe(0);
  });

  it('the cover of a silent Permissions page says "Decide later" and records LATER, not skipped', async () => {
    let later = 0;
    await open('onboarding.permissions', quick(), {
      silent: true,
      onLater: () => {
        later += 1;
      },
    });
    await until(() => q('[data-flow-skip]') !== null);
    const way = must(q<HTMLButtonElement>('[data-flow-skip]'), 'the cover way out');
    expect(way.textContent).toBe('Decide later');
    await interact(async () => way.click());
    expect(later).toBe(1);
  });

  it('a save that fails twice the same way offers "Decide later" beside the failure, and it records LATER', async () => {
    let later = 0;
    const broken: PermissionsFiles = {
      read: async name => file('', { etag: name }),
      write: async () => {
        throw new Error('The daemon answered 500.');
      },
    };
    await open('onboarding.permissions', broken, {
      onLater: () => {
        later += 1;
      },
    });
    await interact(async () => must(q<HTMLInputElement>('input[value="auto"]'), 'limits').click());
    const press = () =>
      interact(async () => next().dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 0 })));
    await press();
    await until(() => q('[data-flow-commit-error]') !== null);
    expect(q('[data-flow-decide-later]'), 'once is not yet twice').toBeNull();
    await press();
    await until(() => q('[data-flow-decide-later]') !== null);
    expect(q('[data-flow-commit-error]')?.textContent).toContain('Try Next again.');
    await interact(async () => must(q<HTMLButtonElement>('[data-flow-decide-later]'), 'Decide later').click());
    expect(later).toBe(1);
  });
});
