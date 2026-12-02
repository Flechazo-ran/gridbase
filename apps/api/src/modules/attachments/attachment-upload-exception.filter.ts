import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpStatus,
  PayloadTooLargeException,
} from "@nestjs/common";
import type { Response } from "express";
import { rm } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { ApiErrorBody } from "../../common/api.exception";
import {
  attachmentTempRoot,
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_ATTACHMENT_FILES_PER_REQUEST,
} from "./attachment.constants";

@Catch(PayloadTooLargeException, BadRequestException)
export class AttachmentUploadExceptionFilter implements ExceptionFilter {
  async catch(exception: PayloadTooLargeException | BadRequestException, host: ArgumentsHost): Promise<void> {
    await this.cleanupTempFiles(host);
    const response = host.switchToHttp().getResponse<Response>();
    const message = exception.message;
    const tooMany = message.includes("Too many files") || message.includes("LIMIT_FILE_COUNT") || message.includes("LIMIT_UNEXPECTED_FILE");
    const tooLarge = exception instanceof PayloadTooLargeException || message.includes("LIMIT_FILE_SIZE");
    if (!tooMany && !tooLarge) {
      const payload = exception.getResponse();
      const validationMessages = typeof payload === "object" && payload !== null && "message" in payload && Array.isArray(payload.message)
        ? payload.message.filter((item): item is string => typeof item === "string")
        : [];
      response.status(exception.getStatus()).json({
        code: "VALIDATION_ERROR",
        message: "请求参数不合法",
        details: validationMessages.length > 0 ? { errors: validationMessages } : {},
      } satisfies ApiErrorBody);
      return;
    }
    response.status(tooLarge ? HttpStatus.PAYLOAD_TOO_LARGE : HttpStatus.BAD_REQUEST).json({
      code: tooLarge ? "FILE_TOO_LARGE" : "FILE_COUNT_EXCEEDED",
      message: tooLarge
        ? "单个附件不能超过 100 MB"
        : `单次请求最多上传 ${MAX_ATTACHMENT_FILES_PER_REQUEST} 个文件`,
      details: {
        maxFiles: MAX_ATTACHMENT_FILES_PER_REQUEST,
        maxFileBytes: MAX_ATTACHMENT_FILE_BYTES,
      },
    } satisfies ApiErrorBody);
  }

  private async cleanupTempFiles(host: ArgumentsHost): Promise<void> {
    const request = host.switchToHttp().getRequest<{ files?: Array<{ path?: string }> }>();
    const root = resolve(attachmentTempRoot());
    await Promise.all((request.files ?? []).flatMap((file) => {
      if (!file.path) return [];
      const path = resolve(file.path);
      const relation = relative(root, path);
      return relation && !relation.startsWith("..") && !isAbsolute(relation)
        ? [rm(path, { force: true }).catch(() => undefined)]
        : [];
    }));
  }
}
