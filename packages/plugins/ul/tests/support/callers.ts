import { deviceStanding, ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { Admission, ApiRequest } from '@ferretry/kernel/contract';

/** Lets every call in with the standing Gate gives it: `x-as: ferret/<id>`, `x-as: device/<id>`, or none for the owner at the machine. */
export const gateStanding = {
  admit: ({ request }: { readonly request: ApiRequest }) => {
    const [kind, id = ''] = (request.headers.get('x-as') ?? 'owner').split('/');
    const standing =
      kind === 'ferret' ? ferretStanding(id as never) : kind === 'device' ? deviceStanding(id) : ownerStanding();
    return { outcome: 'admitted', standing, actor: kind === 'ferret' ? 'ferret' : 'owner-tools' };
  },
  readmit: () => true,
  inventory: (_request: unknown, entries: unknown) => entries,
} as unknown as Admission;

export const as = (who: string) => ({ headers: { 'x-as': who } });
