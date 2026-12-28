/**
 * STAND-IN for a plugin contract this one may not depend on, as in Pulls and Agenda (`contract/others.ts` there): the port is Access's and the
 * generator matches ports by name. Only what is used is restated: which devices are paired now, for a yes that lasts.
 */
import { definePort } from '@ferretry/kernel/contract';

export interface AccessDevicesApi {
  devices(): Promise<readonly { readonly id: string }[]>;
}
export const AccessPort = definePort<AccessDevicesApi>('access');
