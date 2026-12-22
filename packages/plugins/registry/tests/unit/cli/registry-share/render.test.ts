import { describe, it } from 'bun:test';
import { SHARE_LINK_RELAYED_NOTICE } from '../../../../contract/wire/index.ts';
import should from 'should';
import {
  existingMemberWarning,
  renderRegistryTaken,
  renderKeyRemoved,
  renderMemberList,
  renderMemberRenamed,
  renderMemberRevoked,
  renderMint,
  renderShareEnded,
  renderShareList,
} from '../../../../cli/lib/registry-share/render';
import { registry, REGISTRY_ID, OTHER_REGISTRY_ID } from '../registry/fixtures';
import {
  AT,
  KEY_ID,
  LATER,
  LINK,
  RELAYED_LINK,
  MEMBER_ID,
  memberList,
  memberView,
  mintResponse,
  OTHER_KEY_ID,
  SHARE_CODE,
  SHARE_ID,
  shareList,
  shareView,
} from './fixtures';

const registries = [registry(), registry({ id: OTHER_REGISTRY_ID, name: 'Side tools', items: [] })];
const QR = '█▀█\n█▄█';

describe('rendering the shares list', () => {
  it('should say how to start when nothing is shared', () => {
    should(renderShareList(shareList([]), registries)).equal(
      'No shares yet. Make one with: fy registry share <registry> --member <name> --expires 1h',
    );
  });

  it('should show a live single-use share with the registry names', () => {
    const text = renderShareList(shareList(), registries);
    should(text).containEql(`${SHARE_ID} · Sam (${MEMBER_ID}) · live until ${LATER}`);
    should(text).containEql('  Team tools · single use');
  });

  it('should show an ended state by name, several registries, and a registry this machine no longer has by its id', () => {
    const gone = `cat_${'z'.repeat(22)}`;
    const text = renderShareList(
      shareList([shareView({ state: 'expired', registryIds: [REGISTRY_ID, OTHER_REGISTRY_ID, gone] })]),
      registries,
    );
    should(text).containEql(`Sam (${MEMBER_ID}) · expired`);
    should(text).containEql(`Team tools, Side tools, ${gone}`);
  });

  it('should show a multi-use share by how many uses are taken, and who took each', () => {
    const text = renderShareList(
      shareList([
        shareView({
          uses: { kind: 'multi', cap: 5 },
          usedBy: [
            { clientName: 'Firefox on a Mac', keyId: KEY_ID, at: AT },
            { clientName: 'Safari', keyId: OTHER_KEY_ID, at: LATER },
          ],
        }),
      ]),
      registries,
    );
    should(text).containEql('2 of 5 people so far');
    should(text).containEql(`  used by Firefox on a Mac (${KEY_ID}) at ${AT}`);
    should(text).containEql(`  used by Safari (${OTHER_KEY_ID}) at ${LATER}`);
  });

  it('should count a busy sharing link by its whole count and say that only the latest uses are listed', () => {
    const latest = Array.from({ length: 50 }, (_, index) => ({
      clientName: `Browser ${String(index)}`,
      keyId: KEY_ID,
      at: AT,
    }));
    const text = renderShareList(
      shareList([shareView({ uses: { kind: 'multi' }, used: 400, usedBy: latest })]),
      registries,
    );
    should(text).containEql('400 people so far, no limit on people');
    should(text).containEql('  … and 350 earlier uses are not listed');
    should(text.split('\n').filter(line => line.includes('used by '))).have.length(50);
  });

  it('should say a sharing link has no time limit or no limit on people, when it has none', () => {
    const { expiresAt: _none, ...noTime } = shareView({ uses: { kind: 'multi', cap: 5 } });
    const timeless = renderShareList(shareList([noTime]), registries);
    should(timeless).containEql('live, no time limit');
    should(timeless).not.containEql('live until');
    const uncapped = renderShareList(
      shareList([
        shareView({ uses: { kind: 'multi' }, usedBy: [{ clientName: 'Safari', keyId: OTHER_KEY_ID, at: AT }] }),
      ]),
      registries,
    );
    should(uncapped).containEql('1 person so far, no limit on people');
  });

  it('should separate shares by a blank line and say no registries for an empty set', () => {
    const text = renderShareList(shareList([shareView(), shareView({ registryIds: [] })]), registries);
    should(text).containEql('\n\n');
    should(text).containEql('no registries · single use');
  });

  it('should never contain a code or a link', () => {
    should(renderShareList(shareList(), registries)).not.containEql('fy_share_');
  });
});

describe('rendering the members list', () => {
  it('should name the sharing link that made a person', () => {
    const text = renderMemberList(memberList([memberView({ viaShareId: SHARE_ID })]), registries);
    should(text).containEql(`  made by sharing link ${SHARE_ID}`);
  });

  it('should say how to start when nobody has joined', () => {
    should(renderMemberList(memberList([]), registries)).equal(
      'Nobody has joined yet. Share a registry with: fy registry share <registry> --member <name> --expires 1h',
    );
  });

  it('should show a person, what they read, and each browser', () => {
    const text = renderMemberList(memberList(), registries);
    should(text).containEql(`Sam (${MEMBER_ID}) · since ${AT}`);
    should(text).containEql('  reads: Team tools');
    should(text).containEql(`  Firefox on a Mac (${KEY_ID}) · joined ${AT} · last seen ${LATER} · 1 passkey`);
    should(text).not.containEql('may register a passkey');
  });

  it('should say never seen, count passkeys and show an open passkey window', () => {
    const text = renderMemberList(
      memberList([
        memberView({
          registryIds: [],
          keys: [
            {
              keyId: KEY_ID,
              clientName: 'Phone',
              joinedAt: AT,
              passkeys: 0,
              passkeyWindowEndsAt: LATER,
            },
            { keyId: OTHER_KEY_ID, clientName: 'Laptop', joinedAt: AT, lastSeenAt: LATER, passkeys: 2 },
          ],
        }),
      ]),
      registries,
    );
    should(text).containEql('reads: no registries');
    should(text).containEql(
      `Phone (${KEY_ID}) · joined ${AT} · never seen · 0 passkeys · may register a passkey until ${LATER}`,
    );
    should(text).containEql('2 passkeys');
  });

  it('should say no browsers for a person with none, and separate people by a blank line', () => {
    const text = renderMemberList(memberList([memberView({ keys: [] }), memberView({ label: 'Alex' })]), registries);
    should(text).containEql('  no browsers');
    should(text).containEql('\n\n');
  });
});

describe('rendering the one-line outcomes', () => {
  it('should say a share ended and its code no longer works', () => {
    should(renderShareEnded(shareView({ state: 'ended' }))).equal(
      `Ended share ${SHARE_ID} for Sam. Its code no longer works.`,
    );
  });

  it('should say a person was renamed', () => {
    should(renderMemberRenamed(memberView({ label: 'Samuel' }))).equal(`${MEMBER_ID} is now called Samuel.`);
  });

  it('should count what a revoke removed, singular and plural', () => {
    should(renderMemberRevoked('Sam', { memberId: MEMBER_ID, keysRemoved: 2, sharesEnded: 1 })).equal(
      `Removed Sam (${MEMBER_ID}): 2 browsers signed out, 1 share ended.`,
    );
    should(renderMemberRevoked('Sam', { memberId: MEMBER_ID, keysRemoved: 1, sharesEnded: 0 })).equal(
      `Removed Sam (${MEMBER_ID}): 1 browser signed out, 0 shares ended.`,
    );
  });

  it('should say a browser was removed and the others still work', () => {
    should(renderKeyRemoved('Sam', { memberId: MEMBER_ID, keyId: KEY_ID })).equal(
      `Removed browser ${KEY_ID} of Sam. Their other browsers still work.`,
    );
  });

  it('should say a registry was taken away', () => {
    should(renderRegistryTaken('Sam', 'Team tools', { memberId: MEMBER_ID, registryId: REGISTRY_ID })).equal(
      `Sam (${MEMBER_ID}) can no longer read Team tools (${REGISTRY_ID}).`,
    );
  });

  it('should word the existing-member warning around what the person can already read', () => {
    should(existingMemberWarning('Sam')).equal(
      'Whoever opens this link can read everything Sam can read, on top of what you are sharing now.',
    );
  });
});

describe('rendering the mint screen', () => {
  const base = {
    mint: mintResponse(),
    registries,
    qr: QR,
    columns: 80 as number | undefined,
    warning: undefined as string | undefined,
    binaryName: 'fy',
  };

  it('should show who, what, when, the QR, the link once and how to end the share', () => {
    const text = renderMint(base);
    should(text).containEql('Share link for Sam: Team tools');
    should(text).containEql(`live until ${LATER} · single use`);
    should(text).containEql('  █▀█\n  █▄█');
    should(text.split(LINK).length - 1).equal(1);
    should(text).containEql('This is the only time the link is shown.');
    should(text).containEql(`\`fy registry unshare ${SHARE_ID}\``);
    should(text).not.containEql('WARNING');
  });

  it('should say the relay carries a loopback-only machine’s link, right under it, and nothing for a direct one', () => {
    const text = renderMint({ ...base, mint: { ...mintResponse(), link: RELAYED_LINK } });
    should(text).containEql(`${RELAYED_LINK}\n${SHARE_LINK_RELAYED_NOTICE}\n`);
    should(renderMint(base)).not.containEql(SHARE_LINK_RELAYED_NOTICE);
  });

  it('should never print the bare code beside the link', () => {
    should(renderMint(base).replace(LINK, '')).not.containEql(SHARE_CODE);
  });

  it('should print the warning in capitals above the QR when sharing to an existing member', () => {
    const text = renderMint({ ...base, warning: existingMemberWarning('Sam') });
    should(text).containEql('WARNING: Whoever opens this link can read everything Sam can read');
    should(text.indexOf('WARNING')).be.below(text.indexOf('█▀█'));
  });

  it('should withhold a QR wider than the window, say so, and still print the link', () => {
    const text = renderMint({ ...base, columns: 4 });
    should(text).not.containEql('█▀█');
    should(text).containEql('The QR needs 5 columns and this window has 4, so it is not drawn');
    should(text).containEql(LINK);
  });

  it('should draw the QR when it just fits and when the width is unknown', () => {
    should(renderMint({ ...base, columns: 5 })).containEql('█▀█');
    should(renderMint({ ...base, columns: undefined })).containEql('█▀█');
  });

  it('should draw no QR block when none was made', () => {
    const text = renderMint({ ...base, qr: undefined });
    should(text).not.containEql('█');
    should(text).not.containEql('The QR needs');
    should(text).containEql(LINK);
  });

  it('should say the uses taken for a multi-use link, and use the binary name given', () => {
    const text = renderMint({
      ...base,
      binaryName: 'ferretry',
      mint: mintResponse({ uses: { kind: 'multi', cap: 20 } }),
    });
    should(text).containEql('0 of 20 people so far');
    should(text).containEql(`\`ferretry registry unshare ${SHARE_ID}\``);
  });
});
