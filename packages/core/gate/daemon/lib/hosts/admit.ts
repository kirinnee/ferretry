import { BUS_PROTOCOL, type HelloRefusalCode } from '@ferretry/kernel/contract/bus';
import type { LinkAdmission, LinkAdmissionOptions, LinkedHello } from '../../../contract/index.ts';
import type { HostRegistry } from './registry.ts';

export interface LinkAdmissionDeps extends LinkAdmissionOptions {
  readonly registry: HostRegistry;
}

export function linkAdmission(deps: LinkAdmissionDeps): LinkAdmission {
  const { registry } = deps;
  return {
    admit: async open => {
      if (!(await registry.isLive(open.holder))) return false;
      await registry.linked(open.holder);
      return true;
    },
    hello: async (open, hello) => {
      const hostId = open.holder as string;
      if (hello.protocol !== BUS_PROTOCOL) return await refuse(registry, hostId, 'protocol-mismatch');
      // The key proved ONE host. A hello that names another instance is a different process claiming this host's link.
      if (!(await registry.isLive(hostId)) || hello.identity.instance !== hostId)
        return await refuse(registry, hostId, 'unknown-host');
      if (hello.build !== deps.build()) return await refuse(registry, hostId, 'host-build-mismatch');
      return { ok: true, welcome: deps.welcome(hostId), principal: { kind: 'host', hostId } };
    },
    forwardName: open => registry.forwardName(String(open.session)),
  };
}

async function refuse(registry: HostRegistry, hostId: string, code: HelloRefusalCode): Promise<LinkedHello> {
  await registry.refused(hostId, code);
  return { ok: false, code };
}
