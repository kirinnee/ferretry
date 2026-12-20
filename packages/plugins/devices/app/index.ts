import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Devices (app half): empty until the phone screen tab (its own piece) draws the stream this plugin serves. */
export default implementApp(manifest, { build: () => ({}) });
