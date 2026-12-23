import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import mcp from '../../daemon/index.ts';

test('a generic answer to a repository-files approval is refused and the ask stays open: only its own page approves', async () => {
  const store = new StubAsksV2Store();
  const asks = store.view('mcp');
  const h = await testHost({
    plugins: [mcp],
    fakes: { ferrets: new FakeFerrets(), vault: new FakeVault(), sealed: new FakeSealedDocuments(), asks },
  });
  try {
    const raise = async (kind: 'permission' | 'task', key: string) =>
      await asks.raise(
        { kind, title: 'A project waits', why: 'It waits.', about: { kind: 'machine' }, raisedBy: 'daemon' },
        { requestId: key, raiseKey: key as never },
      );
    const files = await raise('permission', 'mcp.repo-files:0123456789abcdef01234567');
    for (const effect of ['approve', 'reject'] as const) {
      const failure = await store
        .view('host')
        .answer(files, { effect }, { requestId: `generic-${effect}` })
        .then(
          () => undefined,
          (error: unknown) => (error as Error).message,
        );
      expect(failure).toContain('Open this item');
    }
    expect((await asks.show(files))?.state).toBe('open');
    // The owner can still close it, and MCP's other asks are answered as before.
    await store.view('host').answer(files, { effect: 'dismiss' }, { requestId: 'not-needed' });
    expect((await asks.show(files))?.state).toBe('dismissed');
    const other = await raise('task', 'mcp.sign-in:linear');
    await store.view('host').answer(other, { effect: 'done' }, { requestId: 'signed-in' });
    expect((await asks.show(other))?.state).toBe('answered');
  } finally {
    await h.stop();
  }
});
