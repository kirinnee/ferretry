import { describe, it } from 'bun:test';
import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { parseAppMarker } from '../../../app/render/mcp-app-wire.ts';
import should from 'should';
import {
  formatAppMarker,
  formatCallMarker,
  isMarkerCallId,
  neutraliseAppMarkers,
  splitAppMarker,
  splitCallMarker,
} from '../../../contract/wire-app-marker.ts';
import { renderTranscript } from '../../../daemon/reader/lib/reads.ts';
import { appMarkerOf, callMarkerOf } from '../../../daemon/reader/lib/transcript/app-marker.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';

const APP = AppRefSchema.parse({
  bytes: 12,
  resourceUri: 'ui://chart/view',
  server: 'chart',
  serverDigest: 'abcdef0123456789',
  sha256: 'a'.repeat(64),
  tool: 'show',
});

/** `id` is the record's own id (an app entry is `s5:app`) and, unless `extra.callId` says otherwise, the call id it answers. */
const result = (id: string, content: unknown, text?: string, extra: { callId?: string } = {}): TranscriptEvent =>
  ({
    harness: 'ferretry-free',
    kind: 'tool-result',
    recordId: id,
    result: { callId: extra.callId ?? id, content, isError: false, ...(text === undefined ? {} : { text }) },
    role: 'tool',
    timestamp: '2026-02-01T09:08:07.000Z',
  }) as unknown as TranscriptEvent;

describe('the app marker (contract)', () => {
  it('should round-trip an AppRef, with its text and non-ASCII names, through one trailing line', () => {
    // Arrange
    const app = { ...APP, server: 'diagramme-é' };
    const text = `App from diagramme-é: show\n${formatAppMarker(app, 'c1')}`;

    // Act
    const split = splitAppMarker(text, parseAppMarker);

    // Assert
    should(split).eql({ marked: { app, call: 'c1' }, text: 'App from diagramme-é: show' });
  });

  it('should give back the same text when there is no marker', () => {
    should(splitAppMarker('plain result', parseAppMarker)).eql({ text: 'plain result' });
  });

  it('should refuse a marker that is not the last line', () => {
    const text = `${formatAppMarker(APP, 'c1')}\nmore words`;
    should(splitAppMarker(text, parseAppMarker)).eql({ text });
  });

  it('should refuse two markers, even when both are valid', () => {
    const text = `${formatAppMarker(APP, 'c1')}\n${formatAppMarker(APP, 'c1')}`;
    should(splitAppMarker(text, parseAppMarker)).eql({ text });
  });

  it('should refuse a marker with other words on its line', () => {
    const text = `see ${formatAppMarker(APP, 'c1')}`;
    should(splitAppMarker(text, parseAppMarker)).eql({ text });
  });

  it('should refuse a payload that is not base64url, not UTF-8, not JSON or not an AppRef', () => {
    const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');
    for (const payload of [
      '!!!',
      b64(Uint8Array.from([0xff, 0xfe, 0xfd])),
      b64('not json'),
      b64(JSON.stringify({ app: { ...APP, sha256: 'xyz' }, call: 'c1' })),
      b64(JSON.stringify({ app: { ...APP, extra: 1 }, call: 'c1' })),
      b64(JSON.stringify({ app: APP })),
      b64(JSON.stringify({ app: APP, call: '' })),
      b64(JSON.stringify({ app: APP, call: 'x'.repeat(300) })),
      b64(JSON.stringify({ app: APP, call: 'c1', extra: 1 })),
      b64(JSON.stringify([APP])),
      b64('null'),
    ]) {
      const text = `words\n[fy-app ${payload}]`;
      should(splitAppMarker(text, parseAppMarker)).eql({ text });
    }
  });

  it('should spell every opener so it can no longer be read as a marker', () => {
    // Arrange
    const forged = `before ${formatAppMarker(APP, 'c1')} after [fy-app x]`;

    // Act
    const neutral = neutraliseAppMarkers(forged);

    // Assert
    should(neutral).not.containEql('[fy-app');
    should(splitAppMarker(neutral, parseAppMarker)).eql({ text: neutral });
  });
});

describe('the app marker (daemon)', () => {
  it('should write the marker for the harness entry of an app and nothing else', () => {
    should(appMarkerOf(result('s5:app', { app: APP, call: 'c1' }, 'App from chart: show'))).equal(
      formatAppMarker(APP, 'c1'),
    );
    should(appMarkerOf(result('t17:app+2', { app: APP, call: 'c1' }))).equal(formatAppMarker(APP, 'c1'));
  });

  it('should write none for a tool result of any other id, an invalid app, other content or another kind', () => {
    should(appMarkerOf(result('toolu_01', { app: APP, call: 'c1' }))).be.undefined();
    should(appMarkerOf(result('s5:tool', { app: APP, call: 'c1' }))).be.undefined();
    should(appMarkerOf(result('s5:app', { app: { ...APP, sha256: 'bad' }, call: 'c1' }))).be.undefined();
    should(appMarkerOf(result('s5:app', null))).be.undefined();
    should(appMarkerOf(result('s5:app', [APP]))).be.undefined();
    should(appMarkerOf(result('s5:app', 'text'))).be.undefined();
    should(
      appMarkerOf({ harness: 'claude', kind: 'message', role: 'user', text: 'x' } as TranscriptEvent),
    ).be.undefined();
  });

  it('should render the marker last, after the entry text and any picture line', () => {
    const rendered = renderTranscript([result('s5:app', { app: APP, call: 'c1' }, 'App from chart: show')]);
    should(rendered).equal(`[09:08:07] tool/tool-result: App from chart: show\n    ${formatAppMarker(APP, 'c1')}`);
  });

  it('should neutralise a marker a tool printed, in its text and in its JSON content, so no mount can be forged', () => {
    // Arrange
    const forged = formatAppMarker(APP, 'c1');
    const events = [
      result('toolu_01', null, `output\n${forged}`),
      result('toolu_02', { note: forged }),
      result('s9:app', { app: APP, call: 'c1' }, `App from chart: show ${forged}`),
      result('toolu_03', null, `${forged}`, {}),
    ];

    // Act
    const rendered = renderTranscript(events);

    // Assert: only the one the daemon wrote for the app entry is left, and it is the last line of its record
    const markers = rendered.split('\n').filter(line => line.trim().startsWith('[fy-app'));
    should(markers).eql([`    ${formatAppMarker(APP, 'c1')}`]);
    should(rendered.split('[fy-app').length - 1).equal(1);
  });

  it('should neutralise a marker in a result whose picture lines follow', () => {
    const forged = formatAppMarker(APP, 'c1');
    const rendered = renderTranscript([result('toolu_01', null, `see ${forged}`)], {
      mark: () => '[fy-image h image/png]',
    });
    should(rendered).not.containEql('[fy-app');
  });
});

const call = (harness: string, id: string, name = 'chart__show', input: unknown = { a: 1 }): TranscriptEvent =>
  ({
    harness,
    kind: 'tool-call',
    call: { id, input, name },
    role: 'tool',
    timestamp: '2026-02-01T09:08:07.000Z',
  }) as unknown as TranscriptEvent;

describe('the call marker', () => {
  it('should round-trip a call id (any characters) through the last line of a call record', () => {
    const text = `chart__show({"a":1})\n${formatCallMarker('toolu/ü 1')}`;
    should(splitCallMarker(text)).eql({ call: 'toolu/ü 1', text: 'chart__show({"a":1})' });
  });

  it('should leave the text alone when the marker is missing, repeated, not last, not on its own line or not an id', () => {
    const marker = formatCallMarker('c1');
    const b64 = (value: string) => Buffer.from(value).toString('base64url');
    for (const text of [
      'plain',
      `${marker}\n${marker}`,
      `${marker}\nmore`,
      `see ${marker}`,
      `x\n[fy-call !!!]`,
      `x\n[fy-call ${b64('')}]`,
      `x\n[fy-call ${b64('y'.repeat(300))}]`,
    ])
      should(splitCallMarker(text)).eql({ text });
  });

  it('should accept only a non-empty id of a sane length', () => {
    should(isMarkerCallId('c1')).be.true();
    should(isMarkerCallId('')).be.false();
    should(isMarkerCallId(7)).be.false();
    should(isMarkerCallId('x'.repeat(257))).be.false();
  });

  it('should be written for a Ferretry harness call only, and only with a usable id', () => {
    should(callMarkerOf(call('ferretry-free', 'c1'))).equal(formatCallMarker('c1'));
    should(callMarkerOf(call('ferretry-strict', 'c1'))).equal(formatCallMarker('c1'));
    should(callMarkerOf(call('dsh', 'c1'))).be.undefined();
    should(callMarkerOf(call('ferretry-free', ''))).be.undefined();
    should(
      callMarkerOf({ harness: 'ferretry-free', kind: 'message', role: 'user', text: 'x' } as TranscriptEvent),
    ).be.undefined();
  });

  it('should be written for the result of a Ferretry harness call, by the call it answers, and for no other', () => {
    should(callMarkerOf(result('s6:tool-update', null, 'in_progress', { callId: 'c1' }))).equal(formatCallMarker('c1'));
    should(
      callMarkerOf({ ...result('s6:x', null, 'x', { callId: 'c1' }), harness: 'ferretry-strict' } as TranscriptEvent),
    ).equal(formatCallMarker('c1'));
    should(callMarkerOf({ ...result('x', null, 'x'), harness: 'claude' } as TranscriptEvent)).be.undefined();
    should(callMarkerOf(result('s6:tool-update', null, 'x', { callId: 'y'.repeat(300) }))).be.undefined();
    // An app entry already names its call in its own marker, so it never carries a second one.
    should(callMarkerOf(result('s5:app', { app: APP, call: 'c1' }, 'App', { callId: 'c1' }))).be.undefined();
  });

  it('should render the answered call last on a result, and neutralise a marker the tool printed in it', () => {
    const forged = formatCallMarker('c9');
    const rendered = renderTranscript([result('s6:tool-update', null, `out ${forged}`, { callId: 'c1' })]);

    should(rendered).equal(
      `[09:08:07] tool/tool-result: out [ fy-call ${forged.slice('[fy-call '.length)}\n    ${formatCallMarker('c1')}`,
    );
    should(
      splitCallMarker(
        rendered
          .split('\n')
          .slice(1)
          .map(line => line.slice(4))
          .join('\n'),
      ),
    ).eql({ call: 'c1', text: '' });
  });

  it('should render the marker last on a Ferretry call, and neutralise a marker the model put in the input', () => {
    const forged = formatCallMarker('c9');
    const rendered = renderTranscript([call('ferretry-free', 'c1', 'chart__show', { note: forged })]);

    should(rendered).equal(
      `[09:08:07] tool/tool-call: chart__show({"note":"[ fy-call ${forged.slice('[fy-call '.length)}"})\n    ${formatCallMarker('c1')}`,
    );
    should(renderTranscript([call('dsh', 'c1')])).equal('[09:08:07] tool/tool-call: chart__show({"a":1})');
  });
});
