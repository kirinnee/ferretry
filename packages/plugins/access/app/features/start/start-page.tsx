/**
 * ACCESS'S DAEMON-LESS `/start` SCREEN: the one stepper that takes a person from "which computer" to a paired browser, where the static
 * get-started page used to be. It opens without any computer and draws no menu around it, like `/pair`.
 *
 * ONE QUESTION AT A TIME, in the app's own step frame: Computer, Install, Start (only for Homebrew and Nix, which install and stop) and Pair.
 * The Pair step is `/pair`'s own Connect page (its scanner, its paste field, its confirm page), given the stepper's bar and Back.
 *
 * WHERE IT IS: the address carries the step (`?step=install`), so a reload keeps it and the browser's Back is one step back; a small
 * versioned key on this device keeps the step and the computer chosen for the next visit (`lib/start-state.ts`, never a code or link). A
 * pairing that worked clears it and leaves the labels of the steps walked for the setup flow's bar (`@ferretry/std` start-walk).
 */
import {
  type DaemonlessPorts,
  type DaemonlessScreenProps,
  daemonHomeHref,
  type StepProgressProps,
} from '@ferretry/app';
import { browserClipboardWriter, type ClipboardWriter } from '@ferretry/app/ui';
import { type ComputerId, rememberWalkedSteps } from '@ferretry/std';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { detectDeviceKind } from '../../lib/device-kind.ts';
import { builtInstallTag } from '../../lib/install-tag.ts';
import {
  clearStartState,
  guessComputer,
  isStartStep,
  readStartState,
  shortStartAddress,
  STEP_LABEL,
  type StartState,
  type StartStepId,
  type StartStorage,
  startSteps,
  writeStartState,
} from '../../lib/start-state.ts';
import { type PairPageEnvironment, pairPage } from '../../pair-page.tsx';
import { daemonId } from '../../shell-pairing.ts';
import {
  ComputerStep,
  InstallStep,
  pairTrouble,
  type ShareHandOver,
  StartStep,
  Troubleshooting,
} from './start-steps.tsx';

/** The browser objects the stepper reads; the page's own unless a suite hands others in. */
export interface StartPageEnvironment extends PairPageEnvironment {
  readonly storage?: () => StartStorage | undefined;
  /** The tab's session storage, where the steps walked wait for the setup flow. */
  readonly sessionStorage?: () => StartStorage | undefined;
  readonly tag?: string | undefined;
  readonly userAgent?: () => string | undefined;
  /** The phone's own Share; `undefined` where the browser has none. */
  readonly share?: () => ShareHandOver | undefined;
  readonly write?: () => ClipboardWriter;
}

/** The address of one step. The first step is the bare `/start`. */
const startHref = (step: StartStepId): string => (step === 'computer' ? '/start' : `/start?step=${step}`);

const browserStorage = (kind: 'local' | 'session') => (): StartStorage | undefined => {
  try {
    return kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
  } catch {
    return undefined; // a browser that refuses storage altogether
  }
};

const browserShare = (): ShareHandOver | undefined => {
  const nav = globalThis.navigator;
  if (typeof nav?.share !== 'function') return undefined;
  return payload => {
    void nav.share(payload).catch(() => undefined); // the person closed the sheet: nothing to say
  };
};

const stepOfAddress = (address: string): StartStepId | undefined => {
  try {
    const wanted = new URL(address).searchParams.get('step');
    return isStartStep(wanted) ? wanted : undefined;
  } catch {
    return undefined;
  }
};

/** The `/start` view over the shell's ports. */
export function startPage(ports: DaemonlessPorts, environment: StartPageEnvironment = {}) {
  const Pair = pairPage(ports, environment);
  const tag = 'tag' in environment ? environment.tag : builtInstallTag();
  const local = environment.storage ?? browserStorage('local');
  const session = environment.sessionStorage ?? browserStorage('session');
  return function StartPage(screen: DaemonlessScreenProps) {
    const { navigate, location } = screen;
    const userAgent = (environment.userAgent ?? (() => globalThis.navigator?.userAgent))();
    const device = (environment.device ?? (() => detectDeviceKind(globalThis.navigator)))();
    const guess = guessComputer(userAgent);
    const write = useMemo(() => (environment.write ?? browserClipboardWriter)(), []);
    const share = useMemo(() => (environment.share ?? browserShare)(), []);
    const [state, setState] = useState<StartState>(() => {
      const kept = readStartState(local(), guess);
      const wanted = stepOfAddress(location());
      const steps = startSteps(kept, tag);
      // The address wins over the kept step (a reload, a Back); a step this choice does not have is the kept one.
      return {
        ...kept,
        step:
          wanted !== undefined && steps.includes(wanted) ? wanted : steps.includes(kept.step) ? kept.step : 'computer',
      };
    });
    // Whether this device really keeps the step: the first write below says so, and every later one renews the answer.
    const [keepsStep, setKeepsStep] = useState<boolean>(() => writeStartState(local(), state));
    const persist = useCallback((next: StartState): void => setKeepsStep(writeStartState(local(), next)), []);
    const snapshot = useSyncExternalStore(ports.daemons.subscribe, ports.daemons.snapshot);
    const closeTo = snapshot.selected === null ? undefined : daemonHomeHref(String(daemonId(snapshot.selected)));
    const steps = startSteps(state, tag);

    // The browser's own Back / Forward: the address says which step it is.
    useEffect(() => {
      const onPop = (): void => {
        const wanted = stepOfAddress(location());
        setState(now => {
          const step = wanted !== undefined && startSteps(now, tag).includes(wanted) ? wanted : 'computer';
          const next = { ...now, step };
          // The kept step follows the address, so a reload at the bare /start does not jump forward again.
          persist(next);
          return next;
        });
      };
      window.addEventListener('popstate', onPop);
      return () => window.removeEventListener('popstate', onPop);
    }, [location, persist]);

    const go = useCallback(
      (next: StartState): void => {
        setState(next);
        persist(next);
        navigate(startHref(next.step));
      },
      [navigate, persist],
    );
    const move = (delta: 1 | -1): StartStepId =>
      steps[Math.min(steps.length - 1, Math.max(0, steps.indexOf(state.step) + delta))] ?? 'computer';

    const progress = (id: StartStepId): StepProgressProps => {
      const at = steps.indexOf(id);
      const next = steps[at + 1];
      return {
        segments: steps.map(step => ({ id: step, label: STEP_LABEL[step] })),
        current: id,
        step: at + 1,
        of: steps.length,
        pages: true,
        ...(next === undefined ? {} : { nextLabel: STEP_LABEL[next] }),
      };
    };
    const back =
      state.step === 'computer'
        ? closeTo === undefined
          ? undefined
          : { label: 'Close', onClick: () => navigate(closeTo) }
        : { onClick: () => go({ ...state, step: move(-1) }) };
    const forward = (): void => go({ ...state, step: move(1) });

    if (state.step === 'pair') {
      return (
        <Pair
          {...screen}
          step={{
            stepper: {
              progress: progress('pair'),
              onBack: () => go({ ...state, step: move(-1) }),
              trouble: <Troubleshooting entries={pairTrouble} />,
            },
            onPaired: () => {
              rememberWalkedSteps(
                session(),
                steps.map(step => STEP_LABEL[step]),
              );
              clearStartState(local());
            },
          }}
        />
      );
    }
    return (
      <main className="fy-pair-main" aria-label="Install Ferretry" data-start-step={state.step}>
        {state.step === 'computer' ? (
          <ComputerStep
            progress={progress('computer')}
            {...(back === undefined ? {} : { back })}
            computer={state.computer}
            nix={state.nix}
            onComputer={(computer: ComputerId) => {
              const next = { ...state, computer };
              setState(next);
              persist(next);
            }}
            onNix={nix => {
              const next = { ...state, nix };
              setState(next);
              persist(next);
            }}
            onNext={forward}
          />
        ) : state.step === 'install' ? (
          <InstallStep
            progress={progress('install')}
            {...(back === undefined ? {} : { back })}
            computer={state.computer}
            nix={state.nix}
            tag={tag}
            device={device}
            address={shortStartAddress(location())}
            write={write}
            share={share}
            keepsStep={keepsStep}
            onNext={forward}
          />
        ) : (
          <StartStep
            progress={progress('start')}
            {...(back === undefined ? {} : { back })}
            device={device}
            write={write}
            onNext={forward}
          />
        )}
      </main>
    );
  };
}
