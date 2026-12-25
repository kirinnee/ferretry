import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { CauseRecord } from '../../../../contract/causes.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { ClientSessionApi } from '../../../../cli/lib/client.ts';
import { renderFerret } from '../../../../cli/lib/session/display.ts';
import { SessionPresenter } from '../../../../cli/lib/session/presenter.ts';
import { SessionStatusController } from '../../../../cli/lib/session/status-controller.ts';
import { sessionView } from './session-fixtures.ts';

const cause = (act: CauseRecord['act'], actor: CauseRecord['actor'], reason: string): CauseRecord => ({
  at: T0,
  act,
  actor,
  reason,
  bootId: 'boot-1',
});

const answering = (answer: () => unknown, calls: unknown[] = []): PluginClient => ({
  call: async <T>(key: string, init?: unknown): Promise<T> => {
    calls.push({ key, init });
    return (await answer()) as T;
  },
  subscribe: () => () => {},
});

describe('fy status says when a start went past the model advice', () => {
  test('one quiet line: the model it used instead of the recommended one, and the reason as written; nothing when it did not', () => {
    const note = { asked: 'Opus 5.6', recommended: 'Sonnet 5.5', reason: 'the small one cannot read images', at: T0 };
    expect(renderFerret({ ...sessionView(), modelCheck: note })).toContain(
      '  Opus 5.6 instead of Sonnet 5.5: the small one cannot read images',
    );
    expect(renderFerret({ ...sessionView(), modelCheck: { reason: 'only this one has the tool', at: T0 } })).toContain(
      '  a model of its own instead of the recommended one: only this one has the tool',
    );
    expect(renderFerret(sessionView()).join('\n')).not.toContain('instead of');
  });
});

describe('fy status says who started, stopped and revived a ferret', () => {
  test('should list each cause with who asked in plain words and why, the owner as "you"', () => {
    // Arrange
    const causes = [
      cause('start', { kind: 'owner' }, 'started by owner'),
      cause('stop', { kind: 'ferret', id: ferretId('lead') }, 'done here'),
      cause('revive', { kind: 'warden' }, 'revived automatically'),
      cause('stop', { kind: 'plugin', id: 'board' }, 'stopped by client'),
      cause('revive', { kind: 'daemon' }, 'revived automatically'),
      cause('revive', { kind: 'reboot' }, 'the machine restarted'),
    ];

    // Act
    const lines = renderFerret(sessionView(), undefined, undefined, causes);

    // Assert
    expect(lines.slice(3)).toEqual([
      '  latest starts and stops:',
      `    ${T0}  start by you: started by owner`,
      `    ${T0}  stop by ferret lead: done here`,
      `    ${T0}  revive by the Warden: revived automatically`,
      `    ${T0}  stop by the board plugin: stopped by client`,
      `    ${T0}  revive by the daemon: revived automatically`,
      `    ${T0}  revive by a reboot: the machine restarted`,
    ]);
  });

  test('should print nothing extra when none is kept or none could be read', () => {
    // Arrange / Act / Assert
    expect(renderFerret(sessionView(), undefined, undefined, [])).toEqual(renderFerret(sessionView()));
    expect(renderFerret(sessionView(), undefined, undefined, undefined)).toEqual(renderFerret(sessionView()));
  });

  test('should read the causes through the status controller, quietly, and never fail without them', async () => {
    // Arrange
    const printed: string[] = [];
    const presenter = new SessionPresenter({
      success: (line: string) => void printed.push(line),
      error: () => {},
      note: () => {},
    } as never);
    const view = sessionView();
    const api = {
      get: async () => view,
      causes: async () => [cause('stop', { kind: 'owner' }, 'enough')],
    } as never;

    // Act
    await new SessionStatusController(api, presenter).execute('wren');
    await new SessionStatusController({ get: async () => view } as never, presenter).execute('wren');

    // Assert
    expect(printed.filter(line => line.includes('stop by you: enough'))).toHaveLength(1);
  });
});

describe('the client reads the causes route', () => {
  test('should ask for the one ferret quietly and hand back its checked causes', async () => {
    // Arrange
    const calls: unknown[] = [];
    const lines = [cause('stop', { kind: 'owner' }, 'enough')];
    const api = new ClientSessionApi(answering(() => ({ causes: lines }), calls));

    // Act
    const read = await api.causes('fern');

    // Assert
    expect(read).toEqual(lines);
    expect(calls).toEqual([
      { key: 'GET /v1/ferrets/:ferretId/causes', init: { params: { ferretId: 'fern' }, quiet: true } },
    ]);
  });

  test('should say nothing, never fail, when the daemon refuses or answers something else', async () => {
    // Arrange
    const refused = Object.assign(new Error('forbidden'), { status: 403 });

    // Act / Assert
    const failing = new ClientSessionApi(
      answering(() => {
        throw refused;
      }),
    );
    expect(await failing.causes('fern')).toBeUndefined();
    for (const answer of [{}, { causes: 7 }, { causes: [{ act: 'stop' }] }, null, undefined])
      expect(await new ClientSessionApi(answering(() => answer)).causes('fern')).toBeUndefined();
  });
});
