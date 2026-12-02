import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import type { Response } from "express";

import type { ApiErrorBody } from "./api.exception";

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string"
  );
}

@Catch(HttpException)
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();

    if (isApiErrorBody(exceptionResponse)) {
      response.status(status).json(exceptionResponse);
      return;
    }

    const validationMessages =
      typeof exceptionResponse === "object" &&
      exceptionResponse !== null &&
      "message" in exceptionResponse &&
      Array.isArray(exceptionResponse.message)
        ? exceptionResponse.message.filter(
            (message): message is string => typeof message === "string",
          )
        : [];

    response.status(status).json({
      code:
        status === HttpStatus.UNAUTHORIZED
          ? "UNAUTHORIZED"
          : status === HttpStatus.TOO_MANY_REQUESTS
            ? "TOO_MANY_LOGIN_ATTEMPTS"
            : status === HttpStatus.BAD_REQUEST
              ? "VALIDATION_ERROR"
              : `HTTP_${status}`,
      message:
        status === HttpStatus.UNAUTHORIZED
          ? "未登录或登录已失效"
          : status === HttpStatus.TOO_MANY_REQUESTS
            ? "登录尝试过于频繁，请稍后再试"
            : status === HttpStatus.BAD_REQUEST
              ? "请求参数不合法"
              : exception.message,
      details:
        validationMessages.length > 0
          ? { errors: validationMessages }
          : {},
    } satisfies ApiErrorBody);
  }
}
