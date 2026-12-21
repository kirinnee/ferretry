/**
 * Lines of the ferrets daemon the `ferrets-daemon` unit group must reach on its own (config/test-groups.json): the
 * coverage ledger wants every file at 100% inside ONE group, and these were reached only by tests in the other ferrets
 * group once the two were split to keep Quick's runner under its memory.
 */
import { describe, expect, test } from 'bun:test';
import { ferretId } from '../../../contract/testing/index.ts';
import { sessionStateDocument } from '../../../daemon/lib/ferrets/session-document.ts';
import { FerretRegistry } from '../../../daemon/lib/registry/registry.ts';
import { MonitorTickStopped } from '../../../daemon/lib/session/monitor/service.ts';
import { record } from './ferrets/route-fixture.ts';

describe('the ferrets daemon group reaches its own lines', () => {
  test('an idle ferret’s session state reads as awaiting the user', () => {
    const doc = sessionStateDocument({ record: { ...record('idle-one'), state: 'idle' }, turn: 3 });
    expect(doc.status).toBe('awaiting_user');
    expect(doc.turn).toBe(3);
  });

  test('declared work for a ferret the registry does not know is kept and changes no summary', () => {
    const changes: string[] = [];
    const registry = new FerretRegistry([], change => changes.push(change.ferret));
    registry.putWorking(ferretId('unknown-one'), undefined);
    expect(changes).toEqual([]);
  });

  test('a stopped monitor tick is its own named error', () => {
    const stopped = new MonitorTickStopped();
    expect(stopped).toBeInstanceOf(Error);
    expect(stopped.name).toBe('MonitorTickStopped');
    expect(stopped.message).toBe('the monitor tick was stopped');
  });
});
