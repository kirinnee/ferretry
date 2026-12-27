import { describe, expect, test } from 'bun:test';
import type { FerretId, Runner, RunnerHandle, RunnerLook } from '../../../../contract/index.ts';
import { agentStateOf } from '../../../../daemon/lib/moves/agent-state.ts';

/**
 * What the gate learns of an agent that keeps no log, from the runner that runs it: an ACP runner says it itself (`quiet`), a pane is
 * read once (`look`), and "could not look" is never "free". Each row gives a runner and gets the answer the real wiring gets.
 */
const HANDLE = '%1' as RunnerHandle;
const FERRET = 'wren' as FerretId;

const rest: RunnerLook = { frame: 'f', working: false, atPrompt: true, permission: false };
const askedOf = (runner: Pick<Runner, 'quiet' | 'look' | 'identify'> | undefined) =>
  agentStateOf(runner, HANDLE, FERRET);

describe('an agent on a runner that says whether it is at rest', () => {
  test('is believed, and nothing live behind the handle is gone', async () => {
    expect(await askedOf({ quiet: async () => 'idle' })).toBe('idle');
    expect(await askedOf({ quiet: async () => 'busy' })).toBe('busy');
    expect(await askedOf({ quiet: async () => undefined })).toBe('gone');
  });

  test('is preferred to its look', async () => {
    expect(await askedOf({ quiet: async () => 'busy', look: async () => rest })).toBe('busy');
  });
});

describe('an agent in a pane (a runner that only looks)', () => {
  test('at its prompt with nothing working goes', async () => {
    expect(await askedOf({ look: async () => rest })).toBe('idle');
  });

  test('a working line, a permission question, a prompt, a dialog or a request is busy', async () => {
    for (const seen of [
      { working: true },
      { permission: true },
      { prompt: 'Allow this?' },
      { dialog: { kind: 'trust' } },
      { request: { tool: 'x' } },
      { atPrompt: false },
    ] as const)
      expect(await askedOf({ look: async () => ({ ...rest, ...seen }) })).toBe('busy');
  });

  test('a look that answers nothing, or throws, is unanswered: refused, never free', async () => {
    expect(await askedOf({ look: async () => undefined })).toBe('unanswered');
    expect(
      await askedOf({
        look: async () => {
          throw new Error('the pane could not be read');
        },
      }),
    ).toBe('unanswered');
  });
});

describe('a pane whose look saw nothing', () => {
  const unseen = async () => undefined;

  test('goes when the runner proves it gone, or keeps only a dead one with no root process (an ended ferret)', async () => {
    expect(await askedOf({ look: unseen, identify: async () => 'gone' })).toBe('gone');
    expect(await askedOf({ look: unseen, identify: async () => ({ handle: HANDLE }) })).toBe('gone');
  });

  test('is refused when a root process is there, when the runner cannot tell, or when asking throws', async () => {
    expect(await askedOf({ look: unseen, identify: async () => ({ handle: HANDLE, pid: 42 }) })).toBe('unanswered');
    expect(await askedOf({ look: unseen, identify: async () => undefined })).toBe('unanswered');
    expect(await askedOf({ look: unseen })).toBe('unanswered');
    expect(
      await askedOf({
        look: unseen,
        identify: async () => {
          throw new Error('the pane could not be identified');
        },
      }),
    ).toBe('unanswered');
  });
});

describe('a runner that can neither say nor look', () => {
  test('is unanswered, and so is no runner at all', async () => {
    expect(await askedOf({})).toBe('unanswered');
    expect(await askedOf(undefined)).toBe('unanswered');
  });
});
