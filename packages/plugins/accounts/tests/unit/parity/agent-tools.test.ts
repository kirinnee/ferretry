/**
 * Parity rows T-0039 … T-0042 (docs/design/rebuild-parity.tsv): today's four secure-copy agent tools. Each is declared by
 * the manifest AND answered by the daemon half, through the test host, as the ferret that calls it. What each one does
 * (the sealed value, the paste, the takeover, the sentinel's absence) is `daemon/secure-copy/composition.test.ts`.
 * `account_propose` (T-0002) and `signin_plan` (T-0043, old name `task_plan`) are the same, below; what each one does is `daemon/lib/proposal-tools.test.ts`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { ferret, owner, type TestHost, testHost } from '@ferretry/kernel/testing';
import accounts from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';

async function built(): Promise<TestHost> {
  return await testHost({
    plugins: [accounts],
    gate: new StandInAdmission(request =>
      request.arrival.kind === 'local' && request.arrival.privileged
        ? ferretStanding('F1' as FerretId)
        : ownerStanding(),
    ),
    uses: { agentControl: { allows: async () => true }, ferrets: { workFolder: async () => ({ folder: '/work/f1' }) } },
    fakes: {
      gate: new FakeGate(),
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new FakeSealedDocuments(),
    },
  });
}

describe("today's secure-copy agent tools", () => {
  let host: TestHost | undefined;
  afterEach(async () => {
    await host?.stop();
    host = undefined;
  });

  /** Declared once, and answered by the half: a call with nothing in it gets the tool's own words, never the skeleton's. */
  async function proves(name: string, answersAsError: boolean): Promise<void> {
    // Arrange
    host = await built();

    // Act
    const answer = await host.tool(name, {}, { as: ferret('F1') });

    // Assert
    expect(manifest.actions.agentTools.filter(tool => tool.name === name)).toHaveLength(1);
    expect(answer.text).not.toContain('is not built yet');
    expect(answer.isError === true).toBe(answersAsError);
  }

  test('T-0039 secure_copy (secure.copy) is declared and answered by the daemon half', async () => {
    await proves('secure_copy', true);
  });

  test('T-0040 secure_discard (secure.discard) is declared and answered by the daemon half', async () => {
    await proves('secure_discard', true);
  });

  test('T-0041 secure_list (secure.list) is declared and answered by the daemon half', async () => {
    await proves('secure_list', false);
  });

  test('T-0042 secure_paste (secure.paste) is declared and answered by the daemon half', async () => {
    await proves('secure_paste', true);
  });

  test('T-0002 account_propose (account.propose) is declared and answered by the daemon half', async () => {
    await proves('account_propose', true);
  });

  test('W1-13 sign_in is declared and answered by the daemon half (a call with nothing in it is stopped at the call, in its own words)', async () => {
    await proves('sign_in', true);
  });

  test('T-0043 signin_plan (task.plan) is declared and answered by the daemon half', async () => {
    await proves('signin_plan', true);
  });

  test('T-0043 task_plan, the old name of signin_plan, is declared and answers identically', async () => {
    host = await built();

    const named = await host.tool('signin_plan', {}, { as: ferret('F1') });
    const old = await host.tool('task_plan', {}, { as: ferret('F1') });

    expect(manifest.actions.agentTools.filter(tool => tool.name === 'task_plan')).toHaveLength(1);
    expect(old).toEqual(named);
  });

  test.each(['account_propose', 'signin_plan', 'task_plan'])(
    '%s asks for a ferret only: a person’s call is refused in a sentence',
    async name => {
      // Arrange
      host = await built();

      // Act
      const answer = await host.tool(name, {}, { as: owner() });

      // Assert
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('Only an agent');
    },
  );
});
