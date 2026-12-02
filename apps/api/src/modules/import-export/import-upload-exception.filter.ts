import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  PayloadTooLargeException,
} from "@nestjs/common";
import type { Response } from "express";

import type { ApiErrorBody } from "../../common/api.exception";

@Catch(PayloadTooLargeException)
export class ImportUploadExceptionFilter implements ExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().status(HttpStatus.PAYLOAD_TOO_LARGE).json({
      code: "IMPORT_FILE_TOO_LARGE",
      message: "导入文件不能超过 20 MB",
      details: {},
    } satisfies ApiErrorBody);
  }
}
