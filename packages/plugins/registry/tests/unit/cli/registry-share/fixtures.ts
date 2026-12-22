import { DaemonIdSchema } from '../../../../contract/wire/foreign.ts';
import {
  type RegistryMemberRegistryRemoved,
  type RegistryMemberKeyRemoved,
  type RegistryMemberList,
  type RegistryMemberRevoked,
  type RegistryMemberView,
  type RegistryShareList,
  type RegistryShareMintRequest,
  type RegistryShareMintResponse,
  RegistryShareCodeSchema,
  type RegistryShareView,
  shareLinkUrl,
} from '../../../../contract/wire/index.ts';
import type { IRegistryGateway } from '../../../../cli/lib/registry/ports';
import type {
  IQrEncoder,
  ISharingGateway,
  IShareScreen,
  ITerminalSize,
} from '../../../../cli/lib/registry-share/ports';
import { registry, registryList, REGISTRY_ID, OTHER_REGISTRY_ID } from '../registry/fixtures';

export const MEMBER_ID = `mbr_${'m'.repeat(22)}`;
export const OTHER_MEMBER_ID = `mbr_${'n'.repeat(22)}`;
export const KEY_ID = `mk_${'k'.repeat(22)}`;
export const OTHER_KEY_ID = `mk_${'j'.repeat(22)}`;
export const SHARE_ID = `shr_${'s'.repeat(22)}`;
export const SHARE_CODE = RegistryShareCodeSchema.parse(`fy_share_${'Q'.repeat(22)}`);
const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}`;
export const AT = '2026-10-31T09:00:00.000Z';
export const LATER = '2026-10-31T10:00:00.000Z';

export const LINK = shareLinkUrl('https://ferretry.pages.dev', {
  daemonUrl: 'https://box.tailnet-abc.ts.net',
  daemonId: DaemonIdSchema.parse(DAEMON_ID),
  code: SHARE_CODE,
});

export function shareView(overrides: Partial<RegistryShareView> = {}): RegistryShareView {
  return {
    shareId: SHARE_ID,
    memberId: MEMBER_ID,
    memberLabel: 'Sam',
    registryIds: [REGISTRY_ID],
    createdAt: AT,
    expiresAt: LATER,
    uses: { kind: 'single' },
    state: 'live',
    used: overrides.usedBy?.length ?? 0,
    usedBy: [],
    ...overrides,
  };
}

export function mintResponse(overrides: Partial<RegistryShareView> = {}): RegistryShareMintResponse {
  return { share: shareView(overrides), code: SHARE_CODE, link: LINK };
}

export function shareList(shares: readonly RegistryShareView[] = [shareView()]): RegistryShareList {
  return { shares: [...shares] };
}

export function memberView(overrides: Partial<RegistryMemberView> = {}): RegistryMemberView {
  return {
    memberId: MEMBER_ID,
    label: 'Sam',
    registryIds: [REGISTRY_ID],
    createdAt: AT,
    keys: [
      {
        keyId: KEY_ID,
        clientName: 'Firefox on a Mac',
        joinedAt: AT,
        lastSeenAt: LATER,
        passkeys: 1,
      },
    ],
    ...overrides,
  };
}

export function memberList(members: readonly RegistryMemberView[] = [memberView()]): RegistryMemberList {
  return { members: [...members] };
}

export type SharingCall =
  | { call: 'mint'; request: RegistryShareMintRequest }
  | { call: 'shares' }
  | { call: 'endShare'; shareId: string }
  | { call: 'members' }
  | { call: 'renameMember'; memberId: string; label: string }
  | { call: 'revokeMember'; memberId: string }
  | { call: 'removeKey'; memberId: string; keyId: string }
  | { call: 'removeRegistry'; memberId: string; registryId: string };

/** An owner gateway that records every call and answers from fixtures. */
export class FakeSharing implements ISharingGateway {
  readonly calls: SharingCall[] = [];

  constructor(
    private readonly state: {
      members: readonly RegistryMemberView[];
      shares: readonly RegistryShareView[];
      mint: RegistryShareMintResponse;
    } = { members: [memberView()], shares: [shareView()], mint: mintResponse() },
  ) {}

  mint(request: RegistryShareMintRequest): Promise<RegistryShareMintResponse> {
    this.calls.push({ call: 'mint', request });
    return Promise.resolve(this.state.mint);
  }
  shares(): Promise<RegistryShareList> {
    this.calls.push({ call: 'shares' });
    return Promise.resolve(shareList(this.state.shares));
  }
  endShare(shareId: string): Promise<RegistryShareView> {
    this.calls.push({ call: 'endShare', shareId });
    return Promise.resolve(shareView({ state: 'ended' }));
  }
  members(): Promise<RegistryMemberList> {
    this.calls.push({ call: 'members' });
    return Promise.resolve(memberList(this.state.members));
  }
  renameMember(memberId: string, label: string): Promise<RegistryMemberView> {
    this.calls.push({ call: 'renameMember', memberId, label });
    return Promise.resolve(memberView({ memberId, label }));
  }
  revokeMember(memberId: string): Promise<RegistryMemberRevoked> {
    this.calls.push({ call: 'revokeMember', memberId });
    return Promise.resolve({ memberId, keysRemoved: 2, sharesEnded: 1 });
  }
  removeKey(memberId: string, keyId: string): Promise<RegistryMemberKeyRemoved> {
    this.calls.push({ call: 'removeKey', memberId, keyId });
    return Promise.resolve({ memberId, keyId });
  }
  removeRegistry(memberId: string, registryId: string): Promise<RegistryMemberRegistryRemoved> {
    this.calls.push({ call: 'removeRegistry', memberId, registryId });
    return Promise.resolve({ memberId, registryId });
  }
}

/** The registries the owner has, listed once per call. */
export class FakeRegistry implements Pick<IRegistryGateway, 'list'> {
  listed = 0;

  constructor(
    private readonly registries = [registry(), registry({ id: OTHER_REGISTRY_ID, name: 'Side tools', items: [] })],
  ) {}

  list(): ReturnType<IRegistryGateway['list']> {
    this.listed += 1;
    return Promise.resolve(registryList(this.registries));
  }
}

export class CapturingShareScreen implements IShareScreen {
  readonly writes: string[] = [];

  write(text: string): void {
    this.writes.push(text);
  }

  get text(): string {
    return this.writes.join('\n');
  }
}

/** The same share minted by a machine that answers only on loopback and is reached through its relay. */
export const RELAYED_LINK = shareLinkUrl('https://ferretry.pages.dev', {
  daemonUrl: 'http://127.0.0.1:7077',
  daemonId: DaemonIdSchema.parse(DAEMON_ID),
  code: SHARE_CODE,
});

/** Today's pairing fixtures (`tests/unit/pair/fixtures.ts`), the two the share screen uses. */
export class StubQrEncoder implements IQrEncoder {
  readonly requests: Array<{ value: string; size: string }> = [];

  constructor(private readonly rendered = '█▀█\n█▄█') {}

  async encode(value: string, size: 'compact' | 'large'): Promise<string> {
    this.requests.push({ value, size });
    return await Promise.resolve(this.rendered);
  }
}

export class FixedTerminalSize implements ITerminalSize {
  constructor(private readonly width: number | undefined) {}

  columns(): number | undefined {
    return this.width;
  }
}
