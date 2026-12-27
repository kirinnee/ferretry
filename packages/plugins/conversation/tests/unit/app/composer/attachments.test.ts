import { DaemonCallError } from '../../../../app/composer/seam.ts';
import { describe, expect, test } from 'bun:test';
import {
  attachmentErrorCopy,
  attachmentErrorMessage,
  attachmentLockCopy,
  attachmentTypeLabel,
  formatAttachmentSize,
  isAttachmentEncryption,
  isBrowserOpenableAttachment,
  isImageMime,
  isRetryableUnlockError,
  isTextExtraction,
  isTextExtractionFailure,
  isTransientUploadFailure,
  DEVICE_WAIT_BYTES,
  normalizeAttachmentMime,
  SIGNED_OUT_COPY,
  textExtractionFailureCopy,
  UPLOAD_CONNECTION_DROPPED_COPY,
  validateAttachmentFile,
} from '../../../../app/composer/attachments.ts';

describe('attachments', () => {
  test('normalizes, classifies, labels, and validates only the supported browser file declarations', () => {
    expect(normalizeAttachmentMime(' IMAGE/PJPEG ; charset=binary')).toBe('image/jpeg');
    expect(normalizeAttachmentMime(undefined)).toBe('');
    expect(isImageMime('image/jpg')).toBe(true);
    expect(isImageMime('application/pdf')).toBe(false);
    expect(attachmentTypeLabel('application/x-pdf')).toBe('PDF document');
    expect(attachmentTypeLabel('text/plain')).toBe('Text file');
    expect(attachmentTypeLabel('text/x-markdown')).toBe('Markdown file');
    expect(attachmentTypeLabel('text/x-csv')).toBe('CSV file');
    expect(attachmentTypeLabel('application/json')).toBe('JSON file');
    expect(attachmentTypeLabel('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(
      'Word document',
    );
    for (const audio of ['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm', 'audio/ogg'])
      expect(attachmentTypeLabel(audio)).toBe('Audio recording');
    expect(attachmentTypeLabel('video/mp4')).toBe('Video');
    expect(attachmentTypeLabel('video/webm')).toBe('Video');
    expect(attachmentTypeLabel('application/x-nobody')).toBe('application/x-nobody');
    expect(attachmentTypeLabel(undefined)).toBe('File');
    expect(isBrowserOpenableAttachment('text/x-markdown')).toBe(true);
    expect(isBrowserOpenableAttachment('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(
      false,
    );
    expect(validateAttachmentFile({ size: 0, type: 'image/png' })).toBe('empty_attachment');
    // No size limit and no list of kinds: only an empty file is refused.
    expect(validateAttachmentFile({ size: DEVICE_WAIT_BYTES + 1, type: 'image/png' })).toBeNull();
    expect(validateAttachmentFile({ size: 40 * 1024 ** 3, type: 'video/quicktime' })).toBeNull();
    expect(validateAttachmentFile({ size: 4, type: 'application/octet-stream' })).toBeNull();
    expect(validateAttachmentFile({ size: 4, type: ' image/jpg ' })).toBeNull();
    expect(validateAttachmentFile({ size: 4, type: 'application/zip' })).toBeNull();
    expect(validateAttachmentFile({ size: 4, type: 'application/x-nobody-knows' })).toBeNull();
  });

  test('accepts only well-formed extraction and encryption metadata', () => {
    expect(isTextExtraction({ method: 'pdfjs', characters: 42, truncated: false, totalPages: 2, pagesRead: 1 })).toBe(
      true,
    );
    expect(isTextExtraction({ method: 'other', characters: 42, truncated: false })).toBe(false);
    expect(isTextExtraction(null)).toBe(false);
    expect(isTextExtractionFailure({ code: 'document_too_complex', message: 'Timed out safely' })).toBe(true);
    expect(isTextExtractionFailure({ code: 'bad-code', message: 'Timed out safely' })).toBe(false);
    expect(isTextExtractionFailure({ code: 'valid_code', message: ' trailing ' })).toBe(false);
    expect(isTextExtractionFailure({ code: 'valid_code', message: 'bad\nmessage' })).toBe(false);
    expect(
      isAttachmentEncryption({ kind: 'pdf', locked: true, expiresAt: '2026-08-01T00:00:00Z', decryptedSize: 4 }),
    ).toBe(true);
    expect(isAttachmentEncryption({ kind: 'pdf', locked: false, expiresAt: 'bad-date' })).toBe(false);
    expect(isAttachmentEncryption({ kind: 'word', locked: true })).toBe(false);
    expect(attachmentLockCopy({ kind: 'pdf', locked: true })).toContain('never written to disk');
    expect(attachmentLockCopy({ kind: 'pdf', locked: false })).toContain('stored original stays encrypted');
    expect(textExtractionFailureCopy('no_extractable_text')).toContain('no readable text');
    expect(textExtractionFailureCopy('future_daemon_code')).toContain('original remains attached');
  });

  test('never leaks opaque storage errors and keeps the one retryable unlock verdict', () => {
    expect(attachmentErrorCopy('mime_mismatch')).toContain('does not match');
    expect(attachmentErrorMessage({ code: 'wrong_password' })).toContain('try again');
    expect(attachmentErrorMessage({ status: 404, message: '/home/daemon/private/file.pdf' })).toContain(
      'no longer available',
    );
    expect(attachmentErrorMessage(new Error('/home/daemon/private/file.pdf'))).toContain('no longer available');
    expect(attachmentErrorMessage({ status: 401, code: 'unauthorized', message: 'unauthorized' })).toBe(
      SIGNED_OUT_COPY,
    );
    expect(SIGNED_OUT_COPY).toContain('pair it again');
    expect(
      attachmentErrorMessage({ status: 401, code: 'unlock_required', message: 'Confirm it is you with a passkey' }),
    ).toBe('Confirm it is you with a passkey');
    expect(attachmentErrorMessage('declared MIME does not match bytes')).toContain('does not match');
    expect(attachmentErrorMessage('unsupported image type')).toContain("isn't supported");
    expect(attachmentErrorMessage('attachment is empty')).toContain('empty');
    expect(attachmentErrorMessage('filename is not safe')).toContain("can't be attached");
    expect(attachmentErrorMessage('invalid session id')).toContain("can't be attached");
    expect(attachmentErrorMessage('corrupt manifest')).toContain('no longer available');
    expect(attachmentErrorMessage({ status: 422, message: 'A safe validation message' })).toBe(
      'A safe validation message',
    );
    expect(attachmentErrorMessage(undefined)).toBe('File could not be attached — try again');
    expect(isRetryableUnlockError('wrong_password')).toBe(true);
    expect(isRetryableUnlockError('decryption_failed')).toBe(false);
  });

  test('derives safe transcript records and display sizes', () => {
    expect(formatAttachmentSize()).toBe('');
    expect(formatAttachmentSize(-1)).toBe('');
    expect(formatAttachmentSize(99)).toBe('99 B');
    expect(formatAttachmentSize(2_048)).toBe('2.0 KB');
    expect(formatAttachmentSize(20 * 1024)).toBe('20 KB');
    expect(formatAttachmentSize(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatAttachmentSize(20 * 1024 * 1024)).toBe('20 MB');
  });
});

describe('why an upload failed, when the daemon said nothing', () => {
  const named = (name: string, message = 'x'): Error => Object.assign(new Error(message), { name });

  test('names a dropped connection, a busy or failing machine, and a file the phone could not read', () => {
    expect(attachmentErrorMessage(new Error('the relay socket closed'))).toBe(
      `${UPLOAD_CONNECTION_DROPPED_COPY} — try again`,
    );
    expect(attachmentErrorMessage(named('CarrierUnavailableError', 'no carrier carried this request'))).toBe(
      `${UPLOAD_CONNECTION_DROPPED_COPY} — try again`,
    );
    expect(attachmentErrorMessage({ status: 503, message: '' })).toBe(
      'The machine could not store the file (HTTP 503) — try again',
    );
    expect(attachmentErrorMessage({ status: 429, message: '' })).toContain('too busy');
    expect(attachmentErrorMessage({ status: 413, message: '' })).toBe(
      'This file is too big for one request. Send it again.',
    );
    expect(attachmentErrorMessage(named('NotReadableError'))).toContain('could not read the file');
    expect(attachmentErrorMessage(named('RangeError'))).toContain('too large');
    expect(attachmentErrorMessage(named('DeviceNotAcceptedError'))).toContain('no longer paired');
    expect(attachmentErrorMessage(named('TimeoutError'))).toContain('timed out');
    // The relay's own 32 MiB refusal still reads as a size, not a dropped connection.
    expect(
      attachmentErrorMessage(named('RelaySessionError', 'this request body is over the 33554432-byte limit')),
    ).toBe('This file is too big for one request. Send it again.');
  });

  test('a connection lost on the way (the real carrier outage, status 0) is a moment, not a final no', () => {
    expect(
      isTransientUploadFailure(
        new DaemonCallError(
          0,
          'carrier_outage',
          'The connection to this machine was lost before it answered.',
          undefined,
          true,
        ),
      ),
    ).toBe(true);
    // An answer of the daemon with status 0 and no carrier mark is still no.
    expect(isTransientUploadFailure(new DaemonCallError(0, 'x', 'odd'))).toBe(false);
  });

  test('a refusal the daemon wrote in words is final: a full disk (507 upload_no_room) is not "try again"; the relay pause is waited out', () => {
    const noRoom = new DaemonCallError(
      507,
      'upload_no_room',
      'This file needs 12 GB. Only 9 GB are free, and Ferretry keeps 5 GB free.',
    );
    expect(isTransientUploadFailure(noRoom)).toBe(false);
    expect(attachmentErrorMessage(noRoom)).toBe(
      'This file needs 12 GB. Only 9 GB are free, and Ferretry keeps 5 GB free.',
    );
    expect(
      isTransientUploadFailure(new DaemonCallError(429, 'upload_paused', 'The relay is nearly full for today.')),
    ).toBe(true);
    // A plain 503 with no words of ours is still a busy machine.
    expect(isTransientUploadFailure(new DaemonCallError(503, 'busy', 'busy'))).toBe(true);
  });

  test('retries only what a moment can change', () => {
    expect(isTransientUploadFailure(new Error('the relay socket closed'))).toBe(true);
    expect(isTransientUploadFailure({ status: 502 })).toBe(true);
    expect(isTransientUploadFailure({ status: 429 })).toBe(true);
    expect(isTransientUploadFailure({ status: 413 })).toBe(false);
    expect(isTransientUploadFailure({ status: 415, code: 'attachment_unsupported_mime' })).toBe(false);
    expect(isTransientUploadFailure(named('NotReadableError'))).toBe(false);
    expect(isTransientUploadFailure(named('DeviceNotAcceptedError'))).toBe(false);
    expect(isTransientUploadFailure(undefined)).toBe(false);
  });
});
