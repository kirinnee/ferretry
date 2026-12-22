import { type ProxiesFile, ProxiesFileSchema } from '../../contract/index.ts';

/** A pool of two (one signs in, one does not) with the machine routed via the first. */
export const GOOD = {
  pool: {
    us1: {
      url: 'http://proxy.example:8080',
      username: '${secret:PROXY_POOL_US1_USER}',
      password: '${secret:PROXY_POOL_US1_PASS}',
    },
    eu1: { url: 'socks5://eu.example:1080' },
  },
  machine: { via: 'us1', onDown: 'stop', scope: ['ferrets'] },
};

export const goodFile = (): ProxiesFile => ProxiesFileSchema.parse(GOOD);
