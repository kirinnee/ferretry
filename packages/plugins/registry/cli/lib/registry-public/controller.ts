import { z } from 'zod';
import type { OwnedRegistryList } from '../../../contract/wire/shared-registry-owner.ts';
import type { RegistryPublicLink } from '../../../contract/wire/registry-public.ts';
import { resolveRegistry } from '../registry/resolve.ts';
import type { IRegistryOutput, IRegistryPrompt } from '../registry/ports.ts';

interface PublicGateway {
  list(): Promise<Pick<OwnedRegistryList, 'registries'>>;
  setVisibility(id: string, visibility: 'public' | 'members'): Promise<unknown>;
  link(id: string): Promise<RegistryPublicLink>;
}
export class PublicRegistryController {
  constructor(
    private readonly gateway: PublicGateway,
    private readonly out: IRegistryOutput,
    private readonly prompt: IRegistryPrompt,
    private readonly interactive: boolean,
  ) {}

  async public(registry: string, state: string, options: { yes?: boolean; json?: boolean }): Promise<void> {
    const parsed = z.enum(['on', 'off']).safeParse(state);
    if (!parsed.success) throw new Error('Choose on or off.');
    const found = resolveRegistry((await this.gateway.list()).registries, registry);
    if (parsed.data === 'on' && options.yes !== true) {
      if (!this.interactive) throw new Error('Pass --yes to make this registry public.');
      const answer = await this.prompt.ask(
        `Anyone can read and install ${found.name}. Code plugins stay members only. Copies already taken stay. Make it public? [y/N]`,
      );
      if (!/^(?:y|yes)$/iu.test(answer.trim())) throw new Error('Cancelled. Nothing was changed.');
    }
    const value = await this.gateway.setVisibility(found.id, parsed.data === 'on' ? 'public' : 'members');
    this.out.success(
      options.json
        ? JSON.stringify(value, null, 2)
        : parsed.data === 'on'
          ? 'Anyone can read and install this registry. Code plugins stay members only.'
          : 'Public sharing stopped. Copies already taken stay.',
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
