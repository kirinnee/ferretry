import { expect, test } from 'bun:test';
import type { UnifiedRecord } from '../../../../contract/index.ts';
import { correlationOf, maskRecord } from '../../../../daemon/lib/tail/conversation.ts';

test('an app with only resource domains masks its words and preserves omitted connection permissions', () => {
  const record: UnifiedRecord = {
    recordId: 'invented-resource-app',
    kind: 'tool-result',
    app: {
      server: 'invented-sensitive-server',
      tool: 'invented-sensitive-tool',
      resourceUri: 'ui://invented-sensitive/panel',
      sha256: 'e'.repeat(64),
      serverDigest: 'invented-sensitive-digest',
      bytes: 12,
      csp: { resourceDomains: ['https://invented-sensitive.example.test'] },
    },
  };
  const masked = maskRecord(
    { longest: 18, mask: text => text.replaceAll('invented-sensitive', 'hidden') },
    record,
    correlationOf('invented-correlation-salt'),
  );
  expect(masked.app).toEqual({
    server: 'hidden-server',
    tool: 'hidden-tool',
    resourceUri: 'ui://hidden/panel',
    sha256: 'e'.repeat(64),
    serverDigest: 'hidden-digest',
    bytes: 12,
    csp: { resourceDomains: ['https://hidden.example.test'] },
  });
  expect(masked.app?.csp).not.toHaveProperty('connectDomains');
  expect(record.app?.csp?.resourceDomains).toEqual(['https://invented-sensitive.example.test']);
});
