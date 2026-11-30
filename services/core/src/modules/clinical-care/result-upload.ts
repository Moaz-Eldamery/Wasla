import { ApiError } from '../../shared/api-error.js';

export const MAX_RESULT_BYTES = 10 * 1024 * 1024;

export interface ResultUpload {
  buffer: Buffer;
  size: number;
  mimetype: string;
  originalname: string;
}

/** Check bytes as well as the caller-supplied MIME type. Never trust a file extension. */
export function validateResultUpload(file?: ResultUpload): ResultUpload {
  if (!file || file.buffer.length === 0) {
    throw new ApiError(
      400,
      'VALIDATION_FAILED',
      'A non-empty result file is required.',
    );
  }
  if (file.buffer.length > MAX_RESULT_BYTES || file.size > MAX_RESULT_BYTES) {
    throw new ApiError(
      413,
      'FILE_TOO_LARGE',
      'Result files must be at most 10 MB.',
    );
  }
  const signatures: Record<string, Buffer> = {
    'application/pdf': Buffer.from('%PDF-'),
    'image/jpeg': Buffer.from([0xff, 0xd8, 0xff]),
    'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  };
  const signature = signatures[file.mimetype];
  if (
    !signature ||
    !file.buffer.subarray(0, signature.length).equals(signature)
  ) {
    throw new ApiError(
      400,
      'FILE_TYPE_NOT_ALLOWED',
      'Upload a PDF, JPEG or PNG with matching file content.',
    );
  }
  return {
    ...file,
    size: file.buffer.length,
    originalname:
      file.originalname
        .split(/[\\/]/)
        .pop()!
        // eslint-disable-next-line no-control-regex -- Strip unsafe filename control characters.
        .replace(/[\x00-\x1f\x7f]/g, '')
        .slice(0, 255) || 'result',
  };
}

/** The lab's flag for a critical result (KAN-56), sent beside the file. */
export interface ResultUrgency {
  urgent: boolean;
  urgentReason: string | null;
}

/**
 * Reads the multipart fields `urgent` ("true" or "false", default false) and
 * `urgentReason` (required, 1 to 300 characters, when urgent). Not urgent
 * clears the reason.
 */
export function validateResultUrgency(fields?: Record<string, unknown>): ResultUrgency {
  const raw = fields?.urgent;
  if (raw !== undefined && raw !== 'true' && raw !== 'false') {
    throw new ApiError(400, 'VALIDATION_FAILED', 'urgent must be "true" or "false".');
  }
  if (raw !== 'true') return { urgent: false, urgentReason: null };
  const reason = typeof fields?.urgentReason === 'string' ? fields.urgentReason.trim() : '';
  if (reason.length < 1 || reason.length > 300) {
    throw new ApiError(
      400,
      'VALIDATION_FAILED',
      'An urgent result needs a reason of 1 to 300 characters.',
    );
  }
  return { urgent: true, urgentReason: reason };
}
