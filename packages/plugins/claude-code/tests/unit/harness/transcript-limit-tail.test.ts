import { describe, it } from 'bun:test';
import should from 'should';
import fiveHour from '../../fixtures/claude-2.1.353-limit/oauth-five-hour.jsonl' with { type: 'text' };
import weekly from '../../fixtures/claude-2.1.353-limit/oauth-seven_day.jsonl' with { type: 'text' };
import sonnet from '../../fixtures/claude-2.1.353-limit/oauth-seven_day_sonnet.jsonl' with { type: 'text' };
import opus from '../../fixtures/claude-2.1.353-limit/oauth-seven_day_opus.jsonl' with { type: 'text' };
import opusScreen from '../../fixtures/claude-2.1.353-limit/oauth-seven_day_opus-120x24.txt' with { type: 'text' };
import continued from '../../fixtures/claude-2.1.353-limit/oauth-five-hour-continued.jsonl' with { type: 'text' };
import apiKey429 from '../../fixtures/claude-2.1.353-limit/apikey-429.jsonl' with { type: 'text' };
import { parseHarnessDialog } from '../../../daemon/lib/pane/harness-dialog.ts';
import { parseTail } from '../../../daemon/lib/harness/transcript.ts';

/**
 * Claude Code 2.1.353 at its subscription limit: a SYNTHETIC assistant record (model `<synthetic>`) with the top-level
 * field `apiError: "usage_limit_reached"` and `apiErrorParams.limit_kind` ("session", "weekly" or "model"). The files are the
 * real ones the program wrote against a made-up model server (paths and ids made up). The tail says it as an error record
 * after the turn's end, by code only: `usage_limit_reached` is the whole login's, `usage_limit_model` one model's.
 */

const END = (jsonl: string) => parseTail(jsonl, false).slice(-2);

describe('the tail of a Claude Code 2.1.353 turn that ended on its subscription limit', () => {
  it.each([
    ['5-hour', fiveHour, 'usage_limit_reached', 'The login hit its 5-hour usage limit'],
    ['weekly', weekly, 'usage_limit_reached', 'The login hit its weekly usage limit'],
    ['Sonnet', sonnet, 'usage_limit_model', 'The login hit its weekly Sonnet limit'],
    ['Opus', opus, 'usage_limit_model', 'The login hit its weekly Opus limit'],
  ])('should end the turn and say the %s limit as a code and our own sentence', (_name, jsonl, code, notice) => {
    // Act
    const [boundary, error] = END(jsonl);

    // Assert
    should(boundary).containDeep({ kind: 'turn', state: 'completed' });
    should(error).containDeep({ kind: 'error', code });
    should((error as { notice?: string }).notice?.split('\n')[0]).equal(notice);
  });

  it("should carry the record's own reset time as a number on the second line, never as the harness's words", () => {
    // Arrange: the fixture's rate_limit_info names the instant in seconds; the notice carries it in milliseconds
    const resetsAt = Number(/"resetsAt":(\d+)/u.exec(fiveHour)?.[1]);

    // Act
    const [, error] = END(fiveHour);

    // Assert
    should(Number.isFinite(resetsAt)).be.true();
    should((error as { notice?: string }).notice).equal(
      `The login hit its 5-hour usage limit\nuntil-ms: ${resetsAt * 1000}`,
    );
  });

  it.each([
    ['has no resetsAt at all', (jsonl: string) => jsonl.replaceAll('"resetsAt"', '"resetsAtNot"')],
    ['has a resetsAt of 0', (jsonl: string) => jsonl.replace(/"resetsAt":\d+/u, '"resetsAt":0')],
    ['has a resetsAt that is text', (jsonl: string) => jsonl.replace(/"resetsAt":\d+/u, '"resetsAt":"soon"')],
  ])('should say the sentence alone, with no until-ms line, when the record %s', (_name, change) => {
    // Arrange: the same real record, with its one time taken out or made unusable
    const unusable = change(fiveHour);
    should(unusable).not.equal(fiveHour);

    // Act
    const [, error] = END(unusable);

    // Assert
    should(error).containDeep({ kind: 'error', code: 'usage_limit_reached' });
    should((error as { notice?: string }).notice).equal('The login hit its 5-hour usage limit');
  });

  it('should read a window it has never heard of as the whole login’s', () => {
    // Arrange
    const unknown = fiveHour
      .replace('"limit_kind":"session"', '"limit_kind":"a_new_kind"')
      .replace('"rateLimitType":"five_hour"', '"rateLimitType":"a_new_window"');

    // Act
    const [, error] = END(unknown);

    // Assert
    should(error).containDeep({ kind: 'error', code: 'usage_limit_reached' });
    should((error as { notice?: string }).notice?.split('\n')[0]).equal('The login hit its usage limit');
  });

  it('should carry none of the words the harness wrote', () => {
    // Act
    const text = JSON.stringify(parseTail(weekly, false));

    // Assert
    should(text).not.containEql('resets');
    should(text).not.containEql("You've hit");
  });
});

describe('the tail of a Claude Code 2.1.337 turn (no limit_kind in the record: read in the program, no real record seen)', () => {
  // The same records with the one field 2.1.337 does not have taken out, and the window changed or removed as the row says.
  const as2_1_337 = (jsonl: string, window?: string | undefined): string =>
    jsonl
      .trim()
      .split('\n')
      .map(line => {
        const record = JSON.parse(line) as Record<string, any>;
        if (record.apiError === undefined) return line;
        delete record.apiErrorParams.limit_kind;
        if (window === undefined) delete record.apiErrorParams.rate_limit_info.rateLimitType;
        else record.apiErrorParams.rate_limit_info.rateLimitType = window;
        return JSON.stringify(record);
      })
      .join('\n');

  it.each([
    ['five_hour', fiveHour, 'five_hour', 'usage_limit_reached', 'The login hit its 5-hour usage limit'],
    ['seven_day', weekly, 'seven_day', 'usage_limit_reached', 'The login hit its weekly usage limit'],
    ['seven_day_opus', opus, 'seven_day_opus', 'usage_limit_model', 'The login hit its weekly Opus limit'],
    ['seven_day_sonnet', sonnet, 'seven_day_sonnet', 'usage_limit_model', 'The login hit its weekly Sonnet limit'],
    [
      'seven_day_overage_included',
      weekly,
      'seven_day_overage_included',
      'usage_limit_reached',
      'The login hit its usage limit',
    ],
    ['overage', weekly, 'overage', 'usage_limit_reached', 'The login hit its usage limit'],
  ])('should read the %s limit, with no kind given, by its window', (_name, jsonl, window, code, notice) => {
    // Act
    const [boundary, error] = END(as2_1_337(jsonl, window));

    // Assert
    should(boundary).containDeep({ kind: 'turn', state: 'completed' });
    should(error).containDeep({ kind: 'error', code });
    should((error as { notice?: string }).notice?.split('\n')[0]).equal(notice);
  });

  it('should read a limit that names neither a kind nor a window as the whole login’s', () => {
    const [, error] = END(as2_1_337(opus, undefined));
    should(error).containDeep({ kind: 'error', code: 'usage_limit_reached' });
    should((error as { notice?: string }).notice?.split('\n')[0]).equal('The login hit its usage limit');
  });

  it('should leave the window alone when the harness DOES say the kind: limit_kind wins', () => {
    // 2.1.353 says "model" for the Opus record: so a window that looked like a whole-login one cannot change it.
    const modelOnFiveHour = opus.replace('"rateLimitType":"seven_day_opus"', '"rateLimitType":"five_hour"');
    should(END(modelOnFiveHour)[1]).containDeep({ code: 'usage_limit_model' });
  });
});

describe('Claude Code 2.1.353 going on by itself after the reset', () => {
  it('should write its own continuation as a harness line and a new turn, after which nothing says the login is at its limit', () => {
    // Act: the real file of a run left standing until the reset (the user line there has origin "auto-continuation")
    const records = parseTail(continued, false);
    const afterLimit = records.slice(records.findIndex(record => record.kind === 'error') + 1);

    // Assert: a message the harness wrote, the answer, the end of the new turn: the newest turn is no limit
    should(afterLimit.map(record => record.kind)).containDeep(['message', 'message', 'turn']);
    should(afterLimit[0]).containDeep({ kind: 'message', role: 'user', inputSource: 'harness' });
    should(afterLimit.some(record => record.kind === 'error')).be.false();
    should(records.at(-1)).containDeep({ kind: 'turn', state: 'completed' });
  });
});

describe('words and errors that are not the harness saying the login is at its limit', () => {
  const asModel = (jsonl: string): string =>
    jsonl
      .trim()
      .split('\n')
      .map(line => {
        const record = JSON.parse(line) as Record<string, any>;
        if (record.apiError === undefined) return line;
        record.message.model = 'claude-haiku-5-5';
        for (const field of [
          'apiError',
          'apiErrorParams',
          'quotaLimits',
          'error',
          'isApiErrorMessage',
          'apiErrorStatus',
        ])
          delete record[field];
        return JSON.stringify(record);
      })
      .join('\n');
  const withoutField = (jsonl: string): string =>
    jsonl
      .trim()
      .split('\n')
      .map(line => {
        const record = JSON.parse(line) as Record<string, any>;
        if (record.apiError === undefined) return line;
        for (const field of ['apiError', 'apiErrorParams', 'quotaLimits']) delete record[field];
        return JSON.stringify(record);
      })
      .join('\n');

  it('should not read a MODEL writing the sentence as a limit', () => {
    should(parseTail(asModel(fiveHour), false).some(record => record.kind === 'error')).be.false();
  });

  it('should not read a synthetic line that has the sentence but not the field as a limit', () => {
    should(parseTail(withoutField(fiveHour), false).some(record => record.kind === 'error')).be.false();
  });

  it('should not read a plain 429 of an API key as a limit of the login', () => {
    should(parseTail(apiKey429, false).some(record => record.kind === 'error')).be.false();
  });
});

describe('the pane of a Claude Code 2.1.353 at its Opus limit', () => {
  it('should be the usage-limit dialog the Warden already reads, naming the Opus limit', () => {
    // Act
    const dialog = parseHarnessDialog(opusScreen);

    // Assert
    should(dialog?.kind).equal('usage-limit');
    should(dialog?.body).containEql('Opus limit');
  });
});
