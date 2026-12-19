import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { attachHandler } from '../../../../../daemon/lib/runtime/mounts/session-attach.ts';
import { consoleInputHandler } from '../../../../../daemon/lib/runtime/mounts/session-console-input.ts';
import { NO_TERMINAL_SENTENCE, paneFerret } from '../../../../../daemon/lib/runtime/mounts/ferret-path.ts';
import { processHandlers } from '../../../../../daemon/lib/runtime/mounts/session-processes.ts';
import { answer, attachSubsystem } from './processes-support.ts';

/**
 * A ferret on the ACP runner (dsh) has no pane: attach, the Console's keys and the Processes list refuse it with one plain
 * sentence, before any pane evidence is gathered. A ferret on tmux (or one whose runner the directory does not say) is
 * untouched.
 */

const directory = (runner: string | undefined, id = 's1') => ({
  asked: [] as string[],
  get: async (asked: FerretId) =>
    asked === id ? ({ id, ...(runner === undefined ? {} : { runner }) } as unknown as FerretSummary) : undefined,
});

const refusingSubsystem = () => {
  const touched: string[] = [];
  const fail = async (id: string): Promise<never> => {
    touched.push(id);
    throw new Error('the pane must not be asked about');
  };
  return {
    touched,
    attach: { resolve: fail },
    pane: { write: async (id: string) => await fail(id) },
    processes: {
      list: async (id: string) => await fail(id),
      output: async (id: string) => await fail(id),
      stop: async (id: string) => await fail(id),
    },
  };
};

describe('a ferret with no pane', () => {
  it('should refuse attach with one plain sentence and never ask the pane', async () => {
    // Arrange
    const world = refusingSubsystem();

    // Act
    const response = await answer(attachHandler(world.attach, directory('acp')));

    // Assert
    should([response.status, response.code, response.error]).deepEqual([409, 'no_terminal', NO_TERMINAL_SENTENCE]);
    should(world.touched).deepEqual([]);
  });

  it('should refuse Console keys and never type', async () => {
    // Arrange
    const world = refusingSubsystem();

    // Act
    const response = await answer(consoleInputHandler(world.pane, directory('acp')), { body: '{"data":"x"}' });

    // Assert
    should([response.status, response.code]).deepEqual([409, 'no_terminal']);
    should(world.touched).deepEqual([]);
  });

  it('should refuse the Processes list, output and stop', async () => {
    // Arrange
    const world = refusingSubsystem();
    const handlers = processHandlers(world.processes, directory('acp'));

    // Act
    const list = await answer(handlers.list);
    const output = await answer(handlers.output, { params: { ferretId: 's1', processId: '4242.987654' } });
    const stop = await answer(handlers.stop, { params: { ferretId: 's1', processId: '4242.987654' } });

    // Assert
    should([list.code, output.code, stop.code]).deepEqual(['no_terminal', 'no_terminal', 'no_terminal']);
    should(world.touched).deepEqual([]);
  });

  it('should say the sentence plainly: no terminal, use the chat', () => {
    // Assert
    should(NO_TERMINAL_SENTENCE).equal(
      'This ferret runs as an agent process, not in a terminal, so there is nothing to attach to or type into. Use its chat.',
    );
  });

  it('should still serve a tmux ferret, and one whose runner is not said', async () => {
    // Act
    const tmux = await answer(attachHandler(attachSubsystem(), directory('tmux')));
    const unsaid = await answer(attachHandler(attachSubsystem(), directory(undefined)));

    // Assert
    should([tmux.status, unsaid.status]).deepEqual([200, 200]);
  });

  it('should keep a missing ferret a 404', async () => {
    // Act
    const response = await answer(attachHandler(attachSubsystem(), directory('acp', 'other')));

    // Assert
    should([response.status, response.code]).deepEqual([404, 'not-found']);
    should(typeof paneFerret).equal('function');
  });
});
