/**
 * Format 1 to 2 of a ferret's `state.json`: nothing in the body changed shape. The open question it keeps (`permissionRequest.what`) may now
 * hold 16,000 characters (it was 500), and an older build refuses the longer one. The bump is for the update's own look: it compares the
 * FORMAT of each stored file, so a long question inside format 1 would not be seen, and an update cut off after the swap could put the old
 * programs back over a ferret they call damaged. Every format 1 body is already a valid format 2 body, so the step only checks what it
 * reads and hands it on. Pure (imports only `zod`).
 */
import { z } from 'zod';

const FormatOne = z.looseObject({ id: z.string().min(1), status: z.string().min(1) });

export const widenRequest = (old: unknown): unknown => FormatOne.parse(old);
