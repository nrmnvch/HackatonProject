/** Error carrying an HTTP status and a machine-readable code. */
export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { error: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }
}

export const validationError = (message, details) => new AppError(400, 'VALIDATION_ERROR', message, details);
export const notFound = (message) => new AppError(404, 'NOT_FOUND', message);
export const conflict = (code, message, details) => new AppError(409, code, message, details);

/**
 * Thrown AFTER a successful commit to simulate the response being lost on the
 * way back to the client. The database already holds the result.
 */
export class LostResponseError extends Error {
  constructor(committedResult) {
    super('Simulated lost response: the operation was committed but the response never reached the client');
    this.code = 'LOST_RESPONSE';
    this.committedResult = committedResult;
  }
}
