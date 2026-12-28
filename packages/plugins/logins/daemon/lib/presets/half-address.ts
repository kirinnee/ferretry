/** The maker's own address for one tool, as the preset writes it: Codex's in its provider, every other tool's in its variable. Pure. */
import { ADDRESS_VARIABLE, type AddressedHalf } from '../../../contract/resting-halves.ts';
import type { MakerAddress } from '../../../contract/half-setup.ts';
import type { ProviderPreset } from './schema.ts';

export const presetHalfAddress =
  (preset: ProviderPreset | undefined): MakerAddress =>
  (half: AddressedHalf) => {
    const part = half === 'copilot' ? preset?.copilot : preset?.halves[half];
    return part?.codexProvider?.baseUrl ?? part?.env[ADDRESS_VARIABLE[half]]?.value;
  };
