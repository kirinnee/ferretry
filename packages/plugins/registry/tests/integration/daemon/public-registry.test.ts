import { it } from 'bun:test';
import {
  publicRegistryRoundTrip,
  privateAndMissingAreTheSame,
  guestRouteSurfaceSweep,
} from '../../support/public-registry-cases.ts';

it(
  'opens one public registry through the real daemon, refuses other surfaces, and closes on off',
  publicRegistryRoundTrip,
);
it('refuses private and missing registries with identical sealed bytes and close codes', privateAndMissingAreTheSame);
it(
  'sweeps both route tables: guests reach no owner or member route and members reach no guest route',
  guestRouteSurfaceSweep,
);
