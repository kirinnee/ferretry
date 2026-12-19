import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Proxies' app half: no screen yet. The settings UI (X7) reads `GET /v1/proxies`; until then this half contributes nothing. */
export default implementApp(manifest, { build: () => ({}) });
