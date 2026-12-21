/**
 * The import routes (docs/secrets.md › Import): `POST /v1/accounts/imports` stages an export file's text, `GET` lists what
 * waits, `DELETE …/:id` cancels, `POST …/:id/commit` saves the picked rows with a passkey bound to exactly that selection.
 * EVERY ONE IS THE OWNER'S: a ferret is refused before the body is read, and no answer carries a password, note or seed.
 */
import {
  claimEveryCallerProof,
  isFerretCall,
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpRequiredBody,
} from '@ferretry/core-gate/contract';
import { ApiError, type ApiResponse, type CallContext, decodeParameter, jsonResponse } from '@ferretry/kernel/contract';
import {
  CommitImportRequestSchema,
  IMPORT_ERROR_CODES,
  IMPORT_MAX_BYTES,
  ImportIdSchema,
  ImportListSchema,
  ImportPreviewSchema,
  ImportResultSchema,
} from '../../contract/routes/index.ts';
import { parseBody } from '../lib/body.ts';
import { type AccountImports, ImportProofMissing, ImportRefused } from '../lib/import/stages.ts';
import { LoginEntryError } from '../lib/accounts.ts';
import { SecretStoreError } from '../lib/seal.ts';

type Call = CallContext;

const ownerOnly = (call: Call, what: string): void => {
  if (!isFerretCall(call)) return;
  throw new ApiError(
    403,
    `a ferret cannot ${what}; the owner does, from the app or \`fy account import\``,
    'forbidden',
  );
};

const pathImportId = (call: Call) => {
  const parsed = ImportIdSchema.safeParse(decodeParameter(call.params.get('id') ?? '') ?? '');
  if (!parsed.success) throw new ApiError(404, 'that import is not waiting', IMPORT_ERROR_CODES.unknownImport);
  return parsed.data;
};

/** A domain refusal as its HTTP answer; anything else is a bug and stays one. */
function mapped(error: unknown): never {
  if (error instanceof ImportRefused) throw new ApiError(error.status, error.message, error.code);
  if (error instanceof SecretStoreError)
    throw new ApiError(error.failure === 'full' ? 409 : 500, error.message, error.failure);
  if (error instanceof LoginEntryError) throw new ApiError(409, error.message, error.refusal);
  throw error;
}

/** The commit's refusal without a proof: the ordinary step-up demand, bound to this selection. */
function proofDemand(call: Call, subject: `imp_${string}`): ApiResponse {
  if (call.governance?.governed !== true)
    return jsonResponse(
      {
        error:
          'saving imported logins needs a passkey, which this machine cannot prove: finish the import from the app on a paired device, where you confirm it with your passkey',
        code: 'forbidden',
      },
      403,
    );
  return jsonResponse(
    {
      error: 'saving these logins needs a passkey confirmation for exactly this selection',
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'secrets', axis: 'configure', act: 'import-accounts', subject },
    } satisfies StepUpRequiredBody,
    403,
  );
}

export function importRoutes(imports: AccountImports) {
  return {
    'POST /v1/accounts/imports': async (call: Call) => {
      ownerOnly(call, 'import logins');
      let text: string;
      try {
        text = await call.request.text(IMPORT_MAX_BYTES);
      } catch {
        throw new ApiError(
          413,
          'That file is larger than 2 MiB: split the export and import the parts.',
          IMPORT_ERROR_CODES.tooLarge,
        );
      }
      try {
        return jsonResponse(ImportPreviewSchema.parse(await imports.stage(text)), 201);
      } catch (error) {
        return mapped(error);
      }
    },
    'GET /v1/accounts/imports': async (call: Call) => {
      ownerOnly(call, 'see waiting imports');
      return jsonResponse(ImportListSchema.parse({ v: 1, imports: await imports.list() }));
    },
    'DELETE /v1/accounts/imports/:id': async (call: Call) => {
      ownerOnly(call, 'cancel an import');
      const id = pathImportId(call);
      return jsonResponse({ id, cancelled: imports.cancel(id) });
    },
    'POST /v1/accounts/imports/:id/commit': async (call: Call) => {
      ownerOnly(call, 'save imported logins');
      const id = pathImportId(call);
      const request = await parseBody(call.request, CommitImportRequestSchema);
      try {
        const result = await imports.commit(id, request, subject =>
          claimEveryCallerProof(call, STEP_UP_ACTS.importAccounts, subject),
        );
        return jsonResponse(ImportResultSchema.parse(result));
      } catch (error) {
        if (error instanceof ImportProofMissing) return proofDemand(call, error.subject);
        return mapped(error);
      }
    },
  };
}
