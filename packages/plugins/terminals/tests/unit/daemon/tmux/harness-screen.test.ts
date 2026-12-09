import { expect, test } from 'bun:test';
import type { HarnessScreenReader, RunSpec } from '@ferretry/core-ferrets/contract';
import {
  harnessController,
  readHarnessPane,
  harnessTurnLook,
  launchChainOf,
} from '../../../../daemon/lib/tmux/harness-screen.ts';
import {
  composerState,
  frameCursor,
  draftBlockingReadiness,
  nextReadinessStep,
  startupSettleStep,
  classifySubmit,
} from '../../../../daemon/lib/tmux/delivery.ts';
import { readComposer } from '../../../../daemon/lib/tmux/composer-screen.ts';
import { turnLookOf } from '../../../../daemon/lib/tmux/turn-look.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';

const pane = {
  alive: true,
  dead: false,
  promptReady: true,
  visible: '› Legacy-looking text',
  history: '',
  cursorX: 2,
  cursorY: 0,
};
const port: TmuxCommandPort = {
  execute: async args => ({
    code: 0,
    stderr: '',
    stdout: args[0] === 'display-message' ? '0||2|0|24|100' : pane.visible,
  }),
};

test('unknown registered harnesses without a reader never use legacy readiness', async () => {
  for (const key of ['opencode', 'fake-third', 'claude', undefined]) {
    const frame = await harnessController(port, { key }).state('fy-test');
    expect(frame.screen?.composer).toBeNull();
    expect(frame.promptReady).toBe(false);
  }
  for (const key of ['claude-code', 'codex']) {
    expect((await harnessController(port, { key }).state('fy-test')).screen).toBeUndefined();
  }
});

test('only the registered key selects a plugin screen reader', async () => {
  let reads = 0;
  const reader: HarnessScreenReader = {
    key: 'opencode',
    read: () => {
      reads++;
      return { working: false, atPrompt: true, composer: { text: '', placeholder: false, pasted: false } };
    },
  };
  for (const key of ['fake-third', 'claude', 'claude-code', 'codex', undefined]) {
    const frame = await harnessController(port, { key, screenReader: reader }).state('fy-test');
    expect(frame.promptReady).toBe(false);
    expect(composerState(frame)).toEqual({ kind: 'unreadable' });
  }
  expect(reads).toBe(0);
  const frame = await harnessController(port, { key: 'opencode', screenReader: reader }).state('fy-test');
  expect(frame.promptReady).toBe(true);
  expect(composerState(frame)).toEqual({ kind: 'empty' });
  expect(reads).toBe(1);
});

test('native controller derives text and ink from one capture and refuses a cursor that moved across it', async () => {
  let metadataReads = 0;
  const captures: Array<readonly string[]> = [];
  const nativePort: TmuxCommandPort = {
    execute: async args => {
      if (args[0] === 'capture-pane') captures.push(args);
      return {
        code: 0,
        stderr: '',
        stdout:
          args[0] === 'display-message' ? `0||${++metadataReads}|0|24|100` : '\x1b[38;2;128;128;128m› Changed frame',
      };
    },
  };
  let reads = 0;
  const frame = await harnessController(nativePort, {
    key: 'opencode',
    screenReader: {
      key: 'opencode',
      read: () => {
        reads++;
        return { working: false, atPrompt: true, composer: null };
      },
    },
  }).state('fy-test', { history: false });
  expect(captures).toHaveLength(1);
  expect(captures[0]).toContain('-e');
  expect(frame.visible).toBe('› Changed frame');
  expect(reads).toBe(0);
  expect(frame.screen?.composer).toBeNull();
  expect(frame.promptReady).toBe(false);
});

test('a failed native capture cannot become an empty composer or invoke the reader', async () => {
  let reads = 0;
  const failed: TmuxCommandPort = {
    execute: async args => ({
      code: args[0] === 'capture-pane' ? 1 : 0,
      stdout: args[0] === 'display-message' ? '0||2|0|24|100' : '',
      stderr: '',
    }),
  };
  const frame = await harnessController(failed, {
    key: 'opencode',
    screenReader: {
      key: 'opencode',
      read: () => {
        reads++;
        throw new Error('must not read a failed capture');
      },
    },
  }).state('fy-test');
  expect(reads).toBe(0);
  expect(frame.visible).toBe('');
  expect(frame.screen?.composer).toBeNull();
  expect(frame.promptReady).toBe(false);
});

test('the plugin composer reading is used for draft and landing evidence; unknown never falls back to legacy text', () => {
  const reading = {
    working: false,
    atPrompt: true,
    composer: { text: 'draft only', placeholder: false, pasted: false },
  };
  const frame = { ...pane, screen: reading };
  expect(composerState(frame)).toEqual({ kind: 'input', text: 'draft only' });
  expect(readComposer(frame.visible, frameCursor(frame))?.text).toBe('draft only');
  const unknown = { ...pane, promptReady: false, screen: { working: true, atPrompt: false, composer: null } };
  expect(composerState(unknown)).toEqual({ kind: 'unreadable' });
  const looked = turnLookOf(unknown, () => 'digest');
  expect(looked.working).toBe(true);
  expect(looked.atPrompt).toBe(false);
  expect(readHarnessPane(pane, { key: 'claude-code' })).toEqual(pane);
  expect(readHarnessPane(pane, undefined).screen?.composer).toBeNull();
  const legacy = { ...frame, visible: 'Waiting for startup', promptReady: false };
  expect(draftBlockingReadiness(legacy)).toBe('draft only');
  expect(startupSettleStep(legacy)).toEqual({ kind: 'settled' });
  expect(nextReadinessStep(unknown, new Map())).toEqual({ kind: 'wait' });
  expect(classifySubmit(legacy, 'draft only', 'chars')).toEqual({ kind: 'holding' });
  expect(classifySubmit({ ...legacy, screen: { ...reading, composer: null } }, 'unreadable', 'chars')).toEqual({
    kind: 'delivered',
    outcome: 'turn-started',
  });
});

test('launch identity carries the reader, and a failing reader becomes unreadable', async () => {
  const reader: HarnessScreenReader = {
    key: 'opencode',
    read: () => {
      throw new Error('unreadable');
    },
  };
  expect(launchChainOf({} as RunSpec)).toBeUndefined();
  const launch = launchChainOf({
    execChain: ['env', 'opencode'],
    harness: 'opencode',
    screenReader: reader,
  } as unknown as RunSpec);
  expect(launch?.screenReader).toBe(reader);
  expect(launch?.through.has('env')).toBe(true);
  expect(harnessTurnLook(pane, () => 'digest', launch).atPrompt).toBe(false);
  expect((await harnessController(port, launch).state('fy-test')).promptReady).toBe(false);
});

test('a registered reader that hints a login ended makes the look carry a login-ended dialog the observer accepts', () => {
  const sentence = 'Authentication failed. Your credentials may be invalid or expired.';
  const hinting: HarnessScreenReader = {
    key: 'kiro',
    read: () => ({ working: true, atPrompt: false, composer: null, loginEnded: sentence }),
  };
  const launch = { key: 'kiro', screenReader: hinting };
  const look = harnessTurnLook({ ...pane, visible: `x\n${sentence}` }, () => 'digest', launch);
  // The observer's own schema accepts this shape for a third harness: core's runner-look cases carry that proof.
  expect(look.dialog).toMatchObject({
    id: expect.stringMatching(/^[0-9a-f]{16}$/u),
    harness: 'kiro',
    kind: 'login-ended',
    title: sentence,
    options: [],
    escape: 'dismiss',
  });
  // the same dialog for the same sentence; none when the reader hints nothing, or the look has no reader key
  expect(harnessTurnLook(pane, () => 'digest', launch).dialog).toEqual(look.dialog);
  const quiet = {
    key: 'kiro',
    screenReader: { key: 'kiro', read: () => ({ working: true, atPrompt: false, composer: null }) },
  };
  expect(harnessTurnLook(pane, () => 'digest', quiet).dialog).toBeUndefined();
  expect(turnLookOf({ ...pane, screen: hinting.read(pane) }, () => 'digest').dialog).toBeUndefined();
});

test('the login-ended hint never blocks a send: the idle prompt stays ready and the look names no blocking prompt', () => {
  const sentence = 'OAuth session expired or revoked';
  const idle = {
    key: 'antigravity',
    screenReader: {
      key: 'antigravity',
      read: () => ({
        working: false,
        atPrompt: true,
        composer: { text: '', placeholder: true, pasted: false },
        loginEnded: sentence,
      }),
    } satisfies HarnessScreenReader,
  };
  const frame = readHarnessPane({ ...pane, promptReady: false, visible: `${sentence}\n> ` }, idle);
  expect(frame.promptReady).toBe(true);
  expect(composerState(frame)).toEqual({ kind: 'empty' });
  const look = harnessTurnLook({ ...pane, promptReady: false, visible: `${sentence}\n> ` }, () => 'digest', idle);
  expect(look).toMatchObject({ atPrompt: true, permission: false });
  expect(look.prompt).toBeUndefined();
  expect(look.request).toBeUndefined();
  expect(look.dialog).toMatchObject({ kind: 'login-ended', harness: 'antigravity' });
});
