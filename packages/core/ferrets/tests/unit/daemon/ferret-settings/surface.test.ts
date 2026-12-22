import { describe, expect, it } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { type FerretId, RuntimeControlError } from '../../../../contract/index.ts';
import type { FerretSettingsChange, FerretSettingsReceipt } from '../../../../contract/ferret-settings.ts';
import {
  changeFromRoute,
  changeFromTool,
  type SettingsChanger,
} from '../../../../daemon/lib/ferret-settings/surface.ts';

const SELF = 'f1' as FerretId;

/** A changer that answers what it is told, and remembers what it was asked. */
class Changer implements SettingsChanger {
  readonly asked: Array<{
    caller: FerretId | undefined;
    target: string;
    change: FerretSettingsChange;
    requestId: string | undefined;
  }> = [];
  failure: unknown;
  outcome: FerretSettingsReceipt['outcome'] = 'applied';
  async change(caller: FerretId | undefined, target: string, change: FerretSettingsChange, requestId?: string) {
    this.asked.push({ caller, target, change, requestId });
    if (this.failure !== undefined) throw this.failure;
    return {
      ferret: SELF,
      outcome: this.outcome,
      change,
      summary: this.outcome === 'applied' ? 'Applied.' : 'Queued. It applies after this turn.',
    } satisfies FerretSettingsReceipt;
  }
}

describe('the route (the CLI path)', () => {
  it('hands the path ferret, the body and the request id to the one service', async () => {
    const changer = new Changer();
    const receipt = await changeFromRoute(changer, SELF, 'f1', { model: 'haiku', effort: 'low' }, 'req-1');
    expect(receipt.outcome).toBe('applied');
    expect(changer.asked).toEqual([
      { caller: SELF, target: 'f1', change: { model: 'haiku', effort: 'low' }, requestId: 'req-1' },
    ]);
  });

  it('refuses a body that names nothing, or something else, as a bad request', async () => {
    const changer = new Changer();
    for (const body of [{}, { model: '' }, { ferret: 'f2', model: 'x' }, 'text', null]) {
      const refused = await changeFromRoute(changer, SELF, 'f1', body, undefined).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ApiError);
      expect((refused as ApiError).status).toBe(400);
      expect((refused as ApiError).code).toBe('invalid_request');
    }
    expect(changer.asked).toEqual([]);
  });

  it('restates each runtime refusal as the status the runtime route answers it with, with the harness words', async () => {
    const table: ReadonlyArray<readonly [RuntimeControlError['failure'], number, string]> = [
      ['invalid', 400, 'invalid_request'],
      ['not_found', 404, 'not-found'],
      ['refused', 409, 'runtime_control_refused'],
      ['busy', 409, 'runtime_control_refused'],
      ['unsupported', 422, 'runtime_control_unsupported'],
      ['catalog_unavailable', 503, 'runtime_catalog_unavailable'],
      ['conflict', 409, 'request_id_reused'],
      ['unsettled', 409, 'runtime_control_unsettled'],
      ['failed', 500, 'runtime_control_failed'],
    ];
    for (const [failure, status, code] of table) {
      const changer = new Changer();
      changer.failure = new RuntimeControlError(failure, 'the harness words');
      const refused = await changeFromRoute(changer, SELF, 'f1', { effort: 'low' }, undefined).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(ApiError);
      expect([(refused as ApiError).status, (refused as ApiError).code, (refused as ApiError).message]).toEqual([
        status,
        code,
        'the harness words',
      ]);
    }
  });

  it('lets a refusal that is not a runtime one go on as it came (the 403 for a ferret outside the lineage)', async () => {
    const changer = new Changer();
    changer.failure = new ApiError(403, 'a ferret acts only on itself and its helpers', 'forbidden');
    const refused = await changeFromRoute(changer, 'f2' as FerretId, 'f1', { effort: 'low' }, undefined).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ status: 403, code: 'forbidden' });
  });
});

describe('the tool (the MCP path)', () => {
  it('is the route: the same service, the same arguments, the same receipt', async () => {
    const viaRoute = new Changer();
    const viaTool = new Changer();
    const routeReceipt = await changeFromRoute(viaRoute, SELF, 'f1', { model: 'haiku', effort: 'low' }, undefined);
    const toolResult = await changeFromTool(viaTool, SELF, { model: 'haiku', effort: 'low' });
    expect(viaTool.asked).toEqual([{ ...viaRoute.asked[0]!, target: SELF }]);
    expect(toolResult).toEqual({ text: routeReceipt.summary, data: routeReceipt });
  });

  it('defaults to the caller itself, and names another ferret with `ferret`', async () => {
    const changer = new Changer();
    await changeFromTool(changer, SELF, { effort: 'high' });
    await changeFromTool(changer, SELF, { effort: 'high', ferret: 'f3' });
    expect(changer.asked.map(ask => [ask.target, ask.change])).toEqual([
      [SELF, { effort: 'high' }],
      ['f3', { effort: 'high' }],
    ]);
  });

  it('says a queued change applies after this turn', async () => {
    const changer = new Changer();
    changer.outcome = 'queued';
    const result = await changeFromTool(changer, SELF, { model: 'haiku' });
    expect(result.text).toBe('Queued. It applies after this turn.');
    expect(result.isError).toBeUndefined();
  });

  it('is an error result, never a throw, for a bad input, a missing ferret and every refusal', async () => {
    const changer = new Changer();
    const empty = await changeFromTool(changer, SELF, {});
    expect(empty.isError).toBe(true);
    expect(empty.text).toContain('name a model or an effort');
    const stray = await changeFromTool(changer, SELF, { model: 'x', surprise: 1 });
    expect(stray.isError).toBe(true);
    const nobody = await changeFromTool(changer, undefined, { model: 'x' });
    expect(nobody.isError).toBe(true);
    expect(nobody.text).toContain('inside a ferret');
    expect(changer.asked).toEqual([]);

    changer.failure = new RuntimeControlError('unsupported', 'Haiku has no such effort');
    expect(await changeFromTool(changer, SELF, { effort: 'low' })).toEqual({
      text: 'Haiku has no such effort',
      isError: true,
    });
    changer.failure = new ApiError(403, 'a ferret acts only on itself and its helpers', 'forbidden');
    expect(await changeFromTool(changer, SELF, { effort: 'low', ferret: 'f2' })).toEqual({
      text: 'a ferret acts only on itself and its helpers',
      isError: true,
    });
  });

  it('a person naming a ferret is served too (no caller, a target)', async () => {
    const changer = new Changer();
    await changeFromTool(changer, undefined, { effort: 'low', ferret: 'f1' });
    expect(changer.asked[0]).toMatchObject({ caller: undefined, target: 'f1' });
  });

  it('lets a failure that is no refusal go on as it came', async () => {
    const changer = new Changer();
    changer.failure = new Error('disk gone');
    await expect(changeFromTool(changer, SELF, { effort: 'low' })).rejects.toThrow('disk gone');
  });
});
