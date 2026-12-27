import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretId } from '@ferretry/kernel/contract';
import { backgroundPart } from '../../../daemon/harness/parts/background.ts';
import type { ClaudeCore } from '../../../daemon/harness/parts/core.ts';

/** Claude says what runs in its background itself: the word its own end-of-turn report carried, while it is not old. */

const harness = backgroundPart({} as unknown as ClaudeCore);
const ferret = 'f1' as FerretId;
const input = (report: 'none' | 'some' | undefined) => ({
  report,
  screen: async () => 'a screen that says nothing of it',
});

describe('what Claude runs in the background', () => {
  it('should be what its own report said', async () => {
    should(await harness.backgroundWork(ferret, input('none'))).equal('none');
    should(await harness.backgroundWork(ferret, input('some'))).equal('some');
  });

  it('should be unknown with no word, and never read from the screen', async () => {
    should(await harness.backgroundWork(ferret, input(undefined))).equal('unknown');
  });
});
