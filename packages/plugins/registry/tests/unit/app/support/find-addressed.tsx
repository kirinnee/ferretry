import { useCallback, useMemo, useState } from 'react';
import { FindPage, type FindPageProps } from '../../../../app/features/find/find-page.tsx';
import { EMPTY_FILTER, type FindFilter } from '../../../../app/features/find/find-model.ts';
import type { FindAddress, FindAddressChange } from '../../../../app/lib/find-address.ts';

export interface AddressChange {
  readonly filter: FindFilter;
  readonly how: FindAddressChange;
}

/** Find over an address held in state, writing every change to `log`: what the router does, without a browser history. */
export function AddressedFind({
  start = EMPTY_FILTER,
  log,
  ...props
}: Omit<FindPageProps, 'address'> & { readonly start?: FindFilter; readonly log?: AddressChange[] }) {
  const [filter, setFilter] = useState(start);
  const change = useCallback(
    (next: FindFilter, how: FindAddressChange): void => {
      log?.push({ filter: next, how });
      setFilter(next);
    },
    [log],
  );
  const address = useMemo<FindAddress>(() => ({ filter, change }), [filter, change]);
  return <FindPage {...props} address={address} />;
}
