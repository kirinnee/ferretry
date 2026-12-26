import { describe, it } from 'bun:test';
import should from 'should';
import { SessionStop } from '../../../../daemon/adapters/tmux/session-stop.ts';

describe('the scope recorded for a ferret', () => {
  it('is replaced by a late look only while it is still the scope that start asked for', async () => {
    // Arrange: a first start asked for old.scope, the ferret was stopped and started again, and the second start asked for new.scope
    const written: (string | undefined)[] = [];
    const stop = new SessionStop(
      {
        scopes: {
          scopeOf: async () => undefined,
          recordScope: async (_session: string, scope: string | undefined) => {
            written.push(scope);
          },
        },
      } as never,
      async () => undefined,
    );
    await stop.recordScope('abc', 'old.scope');
    await stop.recordScope('abc', 'new.scope');

    // Act: the look of the FIRST start settles late and wants to record where it put its pane
    await stop.recordScopeIf('abc', 'old.scope', 'moved-old.scope');

    // Assert: the new start's scope stays
    should(written).deepEqual(['old.scope', 'new.scope']);
  });

  it('is replaced by the look of the start that is still the current one', async () => {
    // Arrange
    const written: (string | undefined)[] = [];
    const stop = new SessionStop(
      {
        scopes: {
          scopeOf: async () => undefined,
          recordScope: async (_session: string, scope: string | undefined) => {
            written.push(scope);
          },
        },
      } as never,
      async () => undefined,
    );
    await stop.recordScope('abc', 'new.scope');

    // Act
    await stop.recordScopeIf('abc', 'new.scope', 'moved-new.scope');

    // Assert
    should(written).deepEqual(['new.scope', 'moved-new.scope']);
  });
});
