import { describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import {
  capProblem,
  changeAudience,
  downloadLinkFailure,
  downloadLinkRequest,
  expiryWords,
  firstLinkDraft,
  linkAudience,
  linkEnd,
  linkExpiries,
  linkState,
  linkWhenEnded,
} from '../../../../app/features/registries/download-link-model.ts';
import { AT, downloadLink, downloadPreview } from '../support/download-links.ts';
import { DIGEST, ITEM } from '../support/registry-views.ts';
import { formatWhen } from '../../../../app/features/registries/registry-sharing-model.ts';

describe('download link choices and words', () => {
  it('starts with Opens once for one day; audiences have their own contract choices', () => {
    const once = firstLinkDraft();
    expect(once).toEqual({ kind: 'one-time', expires: '1d', cap: '' });
    expect(linkAudience(once.kind)).toBe('Opens once');
    const publicDraft = changeAudience(once, 'public');
    expect(publicDraft.expires).toBe('7d');
    expect(linkAudience(publicDraft.kind)).toBe('Anyone with the link');
    expect(changeAudience(publicDraft, 'one-time')).toEqual(once);
    expect(linkExpiries('one-time')).toEqual(['15m', '1h', '3h', '8h', '1d']);
    expect(linkExpiries('public')).toEqual(['1d', '7d', '30d', 'never']);
    expect(expiryWords.never).toBe('Never ends');
  });
  it('only public links have a whole-number cap; whitespace is not zero', () => {
    const draft = changeAudience(firstLinkDraft(), 'public');
    for (const cap of ['', '  ', '1', '10000', ' 50 ']) expect(capProblem({ ...draft, cap })).toBeNull();
    for (const cap of ['0', '-1', '10001', '1.5', '1e2', 'word'])
      expect(capProblem({ ...draft, cap })).toContain('whole number');
    expect(capProblem({ ...firstLinkDraft(), cap: 'broken' })).toBeNull();
  });
  it('binds source or kept version to the preview digest without carrying a hidden one-time cap', () => {
    const preview = downloadPreview();
    expect(downloadLinkRequest({ itemId: ITEM, version: 2 }, preview, { ...firstLinkDraft(), cap: '9' })).toEqual({
      item: { itemId: ITEM, version: 2, digest: DIGEST },
      kind: 'one-time',
      expires: '1d',
    });
    const source = { kind: 'mcp', mcp: 'server' } as const;
    const draft = { ...changeAudience(firstLinkDraft(), 'public'), cap: ' 50 ' };
    expect(downloadLinkRequest({ source }, preview, draft)).toEqual({
      item: { source, digest: DIGEST },
      kind: 'public',
      expires: '7d',
      installCap: 50,
    });
    expect(downloadLinkRequest({ source }, preview, { ...draft, cap: '' })).not.toHaveProperty('installCap');
  });
  it('ages a live link locally without relabelling an ended/pending link', () => {
    const at = Date.parse(AT);
    expect(linkState(downloadLink({ expiresAt: AT }), at)).toBe('expired');
    expect(linkState(downloadLink(), at)).toBe('live');
    expect(linkState(downloadLink({ expiresAt: undefined }), at)).toBe('live');
    expect(linkState(downloadLink({ state: 'ended', expiresAt: AT }), at)).toBe('ended');
    expect(linkState(downloadLink({ state: 'pending' }), at)).toBe('pending');
    expect(linkEnd(undefined)).toBe('No end');
    expect(linkEnd(AT)).toBe(`Ends ${formatWhen(AT, { time: true })}`);
    expect(linkWhenEnded(downloadLink({ state: 'used' }))).toBeNull();
    expect(linkWhenEnded(downloadLink({ state: 'used', endedAt: AT }))).toBe(`Used ${formatWhen(AT, { time: true })}`);
    expect(linkWhenEnded(downloadLink({ state: 'ended', endedAt: AT }))).toBe(
      `Ended ${formatWhen(AT, { time: true })}`,
    );
  });
  it('uses closed failure words, never transport messages or an address', () => {
    const privateMessage = madeUpAddress();
    expect(downloadLinkFailure(new DaemonCallError(409, 'changed_since_preview', privateMessage))).toContain(
      'Preview it again',
    );
    expect(downloadLinkFailure(new DaemonCallError(500, 'unexpected', privateMessage))).toContain('could not complete');
    expect(downloadLinkFailure(new Error(privateMessage))).toContain('Reconnect');
  });
});
function madeUpAddress(): string {
  return `https://fake.example.test/#${'fake'.repeat(5)}`;
}
