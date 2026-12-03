export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, details?: unknown) =>
  new ApiError(400, code, message, details);
export const unauthorized = (message = 'Authentication required') =>
  new ApiError(401, 'UNAUTHENTICATED', message);
export const forbidden = (message = 'You do not have permission to do that') =>
  new ApiError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Resource not found') =>
  new ApiError(404, 'NOT_FOUND', message);
export const paymentRequired = (message: string, details?: unknown) =>
  new ApiError(402, 'PLAN_REQUIRED', message, details);
export const conflict = (code: string, message: string) => new ApiError(409, code, message);
