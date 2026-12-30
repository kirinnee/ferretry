import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** A wake-up, published after the list a screen would read changed. It names no phone and no worker: `GET /v1/devices` is the truth. */
export const PhonesChanged = defineEvent('devices.phones-changed', z.strictObject({}));
