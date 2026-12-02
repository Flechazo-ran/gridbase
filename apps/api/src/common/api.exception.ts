import { HttpException, HttpStatus } from "@nestjs/common";

export interface ApiErrorBody {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

export class ApiException extends HttpException {
  constructor(
    status: HttpStatus,
    code: string,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super({ code, message, details } satisfies ApiErrorBody, status);
  }
}
