import { z } from 'zod';
import type { OwnedRegistryList } from '../../../contract/wire/shared-registry-owner.ts';
import type { RegistryPublicLink } from '../../../contract/wire/registry-public.ts';
import { resolveRegistry } from '../registry/resolve.ts';
import type { IRegistryOutput } from '../registry/ports.ts';

interface PublicGateway {
  list(): Promise<Pick<OwnedRegistryList, 'registries'>>;
  setVisibility(id: string, visibility: 'public' | 'members'): Promise<unknown>;
  link(id: string): Promise<RegistryPublicLink>;
}
export class PublicRegistryController {
  constructor(
    private readonly gateway: PublicGateway,
    private readonly out: IRegistryOutput,
  ) {}

  /**
   * Turning public sharing OFF narrows access and works from here. Turning it ON outlasts any one login, so the
   * daemon always wants a fresh passkey for it — which a terminal cannot give, whatever token it holds (the host's
   * admin token included). So this says plainly where to do it and sends nothing.
   */
  async public(registry: string, state: string, options: { json?: boolean }): Promise<void> {
    const parsed = z.enum(['on', 'off']).safeParse(state);
    if (!parsed.success) throw new Error('Choose on or off.');
    const found = resolveRegistry((await this.gateway.list()).registries, registry);
    if (parsed.data === 'on')
      throw new Error(
        `Making ${found.name} public needs a fresh passkey confirmation, which a terminal cannot give. Do it from the app: Registries › ${found.name} › Public. Nothing was changed.`,
      );
    const value = await this.gateway.setVisibility(found.id, 'members');
    this.out.success(
      options.json ? JSON.stringify(value, null, 2) : 'Public sharing stopped. Copies already taken stay.',
    );
  }

  async link(registry: string, options: { json?: boolean }): Promise<void> {
    const found = resolveRegistry((await this.gateway.list()).registries, registry);
    const value = await this.gateway.link(found.id);
    this.out.success(
      options.json
        ? JSON.stringify(value, null, 2)
        : `${value.link}\nAnyone can read and install this registry. No code or sign-in.\n${value.notice}`,
    );
  }
}
