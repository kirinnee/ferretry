import { describe, it } from 'bun:test';
import { AppRefSchema } from '@ferretry/plugin-acp/contract';
import { parseAppRef } from '../../../app/render/mcp-app-wire.ts';
import should from 'should';
import { formatAppMarker, neutraliseAppMarkers, splitAppMarker } from '../../../contract/wire-app-marker.ts';
import { renderTranscript } from '../../../daemon/reader/lib/reads.ts';
import { appMarkerOf } from '../../../daemon/reader/lib/transcript/app-marker.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';

const APP = AppRefSchema.parse({
  bytes: 12,
  resourceUri: 'ui://chart/view',
  server: 'chart',
  serverDigest: 'abcdef0123456789',
  sha256: 'a'.repeat(64),
  tool: 'show',
});

const result = (callId: string, content: unknown, text?: string, extra: object = {}): TranscriptEvent =>
  ({
    harness: 'ferretry',
    kind: 'tool-result',
    result: { callId, content, isError: false, ...(text === undefined ? {} : { text }), ...extra },
    role: 'tool',
    timestamp: '2026-02-01T09:08:07.000Z',
  }) as unknown as TranscriptEvent;

describe('the app marker (contract)', () => {
  it('should round-trip an AppRef, with its text and non-ASCII names, through one trailing line', () => {
    // Arrange
    const app = { ...APP, server: 'diagramme-é' };
    const text = `App from diagramme-é: show\n${formatAppMarker(app)}`;

    // Act
    const split = splitAppMarker(text, parseAppRef);

    // Assert
    should(split).eql({ app, text: 'App from diagramme-é: show' });
  });

  it('should give back the same text when there is no marker', () => {
    should(splitAppMarker('plain result', parseAppRef)).eql({ text: 'plain result' });
  });

  it('should refuse a marker that is not the last line', () => {
    const text = `${formatAppMarker(APP)}\nmore words`;
    should(splitAppMarker(text, parseAppRef)).eql({ text });
  });

  it('should refuse two markers, even when both are valid', () => {
    const text = `${formatAppMarker(APP)}\n${formatAppMarker(APP)}`;
    should(splitAppMarker(text, parseAppRef)).eql({ text });
  });

  it('should refuse a marker with other words on its line', () => {
    const text = `see ${formatAppMarker(APP)}`;
    should(splitAppMarker(text, parseAppRef)).eql({ text });
  });

  it('should refuse a payload that is not base64url, not UTF-8, not JSON or not an AppRef', () => {
    const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');
    for (const payload of [
      '!!!',
      b64(Uint8Array.from([0xff, 0xfe, 0xfd])),
      b64('not json'),
      b64(JSON.stringify({ ...APP, sha256: 'xyz' })),
      b64(JSON.stringify({ ...APP, extra: 1 })),
    ]) {
      const text = `words\n[fy-app ${payload}]`;
      should(splitAppMarker(text, parseAppRef)).eql({ text });
    }
  });

  it('should spell every opener so it can no longer be read as a marker', () => {
    // Arrange
    const forged = `before ${formatAppMarker(APP)} after [fy-app x]`;

    // Act
    const neutral = neutraliseAppMarkers(forged);

    // Assert
    should(neutral).not.containEql('[fy-app');
    should(splitAppMarker(neutral, parseAppRef)).eql({ text: neutral });
  });
});

describe('the app marker (daemon)', () => {
  it('should write the marker for the harness entry of an app and nothing else', () => {
    should(appMarkerOf(result('s5:app', { app: APP }, 'App from chart: show'))).equal(formatAppMarker(APP));
    should(appMarkerOf(result('t17:app+2', { app: APP }))).equal(formatAppMarker(APP));
  });

  it('should write none for a tool result of any other id, an invalid app, other content or another kind', () => {
    should(appMarkerOf(result('toolu_01', { app: APP }))).be.undefined();
    should(appMarkerOf(result('s5:tool', { app: APP }))).be.undefined();
    should(appMarkerOf(result('s5:app', { app: { ...APP, sha256: 'bad' } }))).be.undefined();
    should(appMarkerOf(result('s5:app', null))).be.undefined();
    should(appMarkerOf(result('s5:app', [APP]))).be.undefined();
    should(appMarkerOf(result('s5:app', 'text'))).be.undefined();
    should(
      appMarkerOf({ harness: 'claude', kind: 'message', role: 'user', text: 'x' } as TranscriptEvent),
    ).be.undefined();
  });

  it('should render the marker last, after the entry text and any picture line', () => {
    const rendered = renderTranscript([result('s5:app', { app: APP }, 'App from chart: show')]);
    should(rendered).equal(`[09:08:07] tool/tool-result: App from chart: show\n    ${formatAppMarker(APP)}`);
  });

  it('should neutralise a marker a tool printed, in its text and in its JSON content, so no mount can be forged', () => {
    // Arrange
    const forged = formatAppMarker(APP);
    const events = [
      result('toolu_01', null, `output\n${forged}`),
      result('toolu_02', { note: forged }),
      result('s9:app', { app: APP }, `App from chart: show ${forged}`),
      result('toolu_03', null, `${forged}`, {}),
    ];

    // Act
    const rendered = renderTranscript(events);

    // Assert: only the one the daemon wrote for the app entry is left, and it is the last line of its record
    const markers = rendered.split('\n').filter(line => line.trim().startsWith('[fy-app'));
    should(markers).eql([`    ${formatAppMarker(APP)}`]);
    should(rendered.split('[fy-app').length - 1).equal(1);
  });

  it('should neutralise a marker in a result whose picture lines follow', () => {
    const forged = formatAppMarker(APP);
    const rendered = renderTranscript([result('toolu_01', null, `see ${forged}`)], {
      mark: () => '[fy-image h image/png]',
    });
    should(rendered).not.containEql('[fy-app');
  });
});
