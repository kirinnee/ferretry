/**
 * The terminal listing asks tmux again when the server exits as it is asked (`server exited unexpectedly`). The unit test passes its
 * own pause; this one leaves it out, so the pause the runtime brings itself (a real wait of 40 ms) is run too.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { TmuxTerminalRuntime } from '../../../../daemon/adapters/terminal/tmux-terminal-runtime.ts';
import type { TmuxCommandResult } from '../../../../daemon/lib/tmux/contracts.ts';
import { ScriptedTmux } from '../../../support/daemon/half.ts';

const EXITED: Partial<TmuxCommandResult> = { code: 1, stdout: '', stderr: 'server exited unexpectedly\n' };
const ABSENT: Partial<TmuxCommandResult> = {
  code: 1,
  stdout: '',
  stderr: 'no server running on /tmp/tmux-1000/default\n',
};

describe('the terminal listing with the pause it brings itself', () => {
  it('waits a real 40 ms between the asks, then finds the server gone and no terminals', async () => {
    let at = 0;
    const tmux = new ScriptedTmux(() => [EXITED, ABSENT][Math.min(at++, 1)] ?? {});
    const runtime = new TmuxTerminalRuntime(tmux, () => 0, { shell: async () => '/bin/sh' });
    const started = performance.now();
    should(await runtime.list()).deepEqual([]);
    should(performance.now() - started).be.aboveOrEqual(30);
    should(tmux.calls).have.length(2);
  });
});
