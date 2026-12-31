/** Shared error type for transcript extraction (browser mirrors + server API). */

export class ApiError extends Error {
  constructor(message, { code = 'UNKNOWN', status = 0, retryAfter = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}
