import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/**
 * Tools' app half. Wave 4a ships no screen: installs are made with `fy tool` and read through `GET /v1/tools`. The sign-in
 * list (wave 3) reads `GET /v1/tools/sign-ins` for its `kind: 'tool'` rows when it merges, and a Tools settings tab is a later
 * slice; until then this half contributes nothing.
 */
export default implementApp(manifest, { build: () => ({}) });
