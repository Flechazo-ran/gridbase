import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { Response } from "express";

import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { AttachmentStorageService } from "./attachment-storage.service";
import { AttachmentUploadExceptionFilter } from "./attachment-upload-exception.filter";
import { attachmentMulterOptions } from "./attachment-upload.config";
import { AttachmentsService } from "./attachments.service";
import {
  AttachmentMutationResponseDto,
  AttachmentReorderDto,
  AttachmentVersionDto,
} from "./dto/attachment.dto";
import type { AttachmentUploadFile } from "./attachments.types";

@ApiTags("attachments")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@ApiForbiddenResponse({ description: "Requires edit permission or admin" })
@UseGuards(AuthGuard)
@Controller()
export class AttachmentsController {
  constructor(
    private readonly attachments: AttachmentsService,
    private readonly storage: AttachmentStorageService,
  ) {}

  @Post("records/:recordId/fields/:fieldId/attachments")
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FilesInterceptor("files", 20, attachmentMulterOptions))
  @UseFilters(AttachmentUploadExceptionFilter)
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      required: ["files", "version"],
      properties: {
        files: { type: "array", items: { type: "string", format: "binary" }, maxItems: 20 },
        version: { type: "integer", minimum: 1 },
      },
    },
  })
  @ApiOperation({ summary: "Upload one or more attachments to a Record field (edit)" })
  @ApiOkResponse({ type: AttachmentMutationResponseDto })
  upload(
    @Param("recordId") recordId: string,
    @Param("fieldId") fieldId: string,
    @Body() input: AttachmentVersionDto,
    @UploadedFiles() files: AttachmentUploadFile[],
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.attachments.upload(recordId, fieldId, input.version, files ?? [], user, this.context(user, request));
  }

  @Delete("records/:recordId/fields/:fieldId/attachments/:attachmentId")
  @ApiOperation({ summary: "Soft-remove an attachment from a Record (edit)" })
  @ApiOkResponse({ type: AttachmentMutationResponseDto })
  @ApiNotFoundResponse({ description: "ATTACHMENT_NOT_FOUND" })
  remove(
    @Param("recordId") recordId: string,
    @Param("fieldId") fieldId: string,
    @Param("attachmentId") attachmentId: string,
    @Query() input: AttachmentVersionDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.attachments.remove(recordId, fieldId, attachmentId, input.version, user, this.context(user, request));
  }

  @Patch("records/:recordId/fields/:fieldId/attachments/reorder")
  @ApiOperation({ summary: "Replace the complete attachment order (edit)" })
  @ApiOkResponse({ type: AttachmentMutationResponseDto })
  reorder(
    @Param("recordId") recordId: string,
    @Param("fieldId") fieldId: string,
    @Body() input: AttachmentReorderDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.attachments.reorder(recordId, fieldId, input.version, input.attachmentIds, user, this.context(user, request));
  }

  @Get("attachments/:attachmentId/download")
  @ApiOperation({ summary: "Stream an authorized attachment download (view)" })
  @ApiProduces("application/octet-stream")
  async download(
    @Param("attachmentId") attachmentId: string,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const attachment = await this.attachments.download(attachmentId, user, this.context(user, request));
    response.status(HttpStatus.OK);
    response.setHeader("Content-Type", attachment.mimeType);
    response.setHeader("Content-Length", String(attachment.fileSize));
    response.setHeader("Content-Disposition", this.contentDisposition(attachment.originalName));
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Content-Security-Policy", "sandbox");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const stream = this.storage.createDownloadStream(attachment.path);
    stream.once("error", (error) => response.destroy(error));
    stream.pipe(response);
  }

  @Get("attachments/:attachmentId/preview")
  @ApiOperation({ summary: "Preview an authorized PDF or image attachment inline (view)" })
  async preview(
    @Param("attachmentId") attachmentId: string,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const attachment = await this.attachments.download(attachmentId, user, this.context(user, request));
    if (attachment.mimeType !== "application/pdf" && !attachment.mimeType.startsWith("image/")) {
      response.status(HttpStatus.UNSUPPORTED_MEDIA_TYPE).json({ code: "ATTACHMENT_PREVIEW_UNSUPPORTED", message: "该文件类型仅支持下载" });
      return;
    }
    response.status(HttpStatus.OK);
    response.setHeader("Content-Type", attachment.mimeType);
    response.setHeader("Content-Length", String(attachment.fileSize));
    response.setHeader("Content-Disposition", this.contentDisposition(attachment.originalName, "inline"));
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Content-Security-Policy", "sandbox");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const stream = this.storage.createDownloadStream(attachment.path);
    stream.once("error", (error) => response.destroy(error));
    stream.pipe(response);
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }

  private contentDisposition(filename: string, disposition: "attachment" | "inline" = "attachment"): string {
    const safe = Array.from(String(filename || "attachment"), (character) => {
      const code = character.charCodeAt(0);
      return character === "\\" || character === '"' || character === ";" || code < 32 || code === 127
        ? "_"
        : character;
    }).join("")
      .replace(/\.+$/g, "")
      .slice(0, 180) || "attachment";
    const encoded = encodeURIComponent(safe).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    const fallback = safe.replace(/[^\x20-\x7e]/g, "_");
    return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  }
}
