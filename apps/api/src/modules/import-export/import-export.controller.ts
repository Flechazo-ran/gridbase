import { createReadStream } from "node:fs";

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiForbiddenResponse,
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
import {
  CommitImportDto,
  ExportTableDto,
  PreviewImportDto,
  ValidateImportDto,
} from "./dto/import-export.dto";
import { ExportService } from "./export.service";
import { MAX_IMPORT_FILE_BYTES } from "./import-export.constants";
import { ImportExportService } from "./import-export.service";
import type { UploadedImportFile } from "./import-export.types";
import { ImportUploadExceptionFilter } from "./import-upload-exception.filter";

@ApiTags("import-export")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@ApiForbiddenResponse({ description: "Requires table edit permission for templates/imports, manage permission for data export, or admin" })
@UseGuards(AuthGuard)
@Controller("tables/:tableId")
export class ImportExportController {
  constructor(
    private readonly importExport: ImportExportService,
    private readonly exports: ExportService,
  ) {}

  @Post("imports/preview")
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor("file", { limits: { files: 1, fileSize: MAX_IMPORT_FILE_BYTES } }))
  @UseFilters(ImportUploadExceptionFilter)
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      required: ["file"],
      properties: {
        file: { type: "string", format: "binary" },
        encoding: { type: "string", enum: ["auto", "utf-8", "gb18030"] },
        delimiter: { type: "string", enum: ["auto", "comma", "tab", "semicolon"] },
        sheetName: { type: "string" },
      },
    },
  })
  @ApiOperation({ summary: "Inspect an XLSX/CSV file without writing business data (edit)" })
  @ApiOkResponse({ description: "Ephemeral import session and raw preview" })
  preview(
    @Param("tableId") tableId: string,
    @UploadedFile() file: UploadedImportFile,
    @Body() input: PreviewImportDto,
    @CurrentUser() user: AuthUserDto,
  ) {
    return this.importExport.preview(tableId, file, input, user);
  }

  @Post("imports/:importSessionId/validate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Validate every mapped import row without writing business data (edit)" })
  @ApiOkResponse({ description: "Full validation summary and validationHash" })
  validate(
    @Param("tableId") tableId: string,
    @Param("importSessionId") importSessionId: string,
    @Body() input: ValidateImportDto,
    @CurrentUser() user: AuthUserDto,
  ) {
    return this.importExport.validate(tableId, importSessionId, input, user);
  }

  @Post("imports/:importSessionId/commit")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Atomically append all validated import rows (edit)" })
  @ApiOkResponse({ description: "Atomic import result" })
  commit(
    @Param("tableId") tableId: string,
    @Param("importSessionId") importSessionId: string,
    @Body() input: CommitImportDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.importExport.commit(tableId, importSessionId, input, user, this.context(user, request));
  }

  @Delete("imports/:importSessionId")
  @ApiOperation({ summary: "Cancel an owned import session and delete its temporary file (edit)" })
  @ApiOkResponse({ description: "Session cancelled" })
  cancel(
    @Param("tableId") tableId: string,
    @Param("importSessionId") importSessionId: string,
    @CurrentUser() user: AuthUserDto,
  ) {
    return this.importExport.cancel(tableId, importSessionId, user);
  }

  @Get("imports/template")
  @ApiOperation({ summary: "Download a blank XLSX import template with field instructions (edit)" })
  @ApiProduces("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
  async template(
    @Param("tableId") tableId: string,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const artifact = await this.exports.createTemplate(tableId, user, this.context(user, request));
    response.status(HttpStatus.OK);
    response.setHeader("Content-Type", artifact.contentType);
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="template.xlsx"; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
    );
    response.setHeader("X-Export-Row-Count", "0");
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      void this.exports.remove(artifact);
    };
    response.once("finish", cleanup);
    response.once("close", cleanup);
    const stream = createReadStream(artifact.path);
    stream.once("error", (streamError) => response.destroy(streamError));
    stream.pipe(response);
  }

  @Post("exports")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Stream a server-paged XLSX or UTF-8 BOM CSV export (manage)" })
  @ApiProduces(
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "text/csv",
  )
  async exportTable(
    @Param("tableId") tableId: string,
    @Body() input: ExportTableDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const artifact = await this.exports.create(tableId, input, user, this.context(user, request));
    response.status(HttpStatus.OK);
    response.setHeader("Content-Type", artifact.contentType);
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="export.${input.format}"; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
    );
    response.setHeader("X-Export-Row-Count", String(artifact.rowCount));
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      void this.exports.remove(artifact);
    };
    response.once("finish", cleanup);
    response.once("close", cleanup);
    const stream = createReadStream(artifact.path);
    stream.once("error", (streamError) => response.destroy(streamError));
    stream.pipe(response);
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }
}
