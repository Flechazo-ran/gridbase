import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, Req, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, Min } from "class-validator";

import { AuthGuard } from "../../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../../auth/auth.types";
import { CurrentUser } from "../../auth/current-user.decorator";
import { ParticipantImportCommitDto, ParticipantImportPreviewDto } from "./dto/participant-import.dto";
import { ParticipantImportService } from "./participant-import.service";
import { ParticipantSourceExtractionService } from "./participant-source-extraction.service";
import { StandardManagementService } from "./standard-management.service";

class DeleteParticipantQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

@ApiTags("business-participant-import")
@ApiCookieAuth("cookieAuth")
@UseGuards(AuthGuard)
@Controller("business/participant-import")
export class ParticipantImportController {
  constructor(
    private readonly service: ParticipantImportService,
    private readonly extraction: ParticipantSourceExtractionService,
    private readonly business: StandardManagementService,
  ) {}

  @Post("sources/extract")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 15 * 1024 * 1024, files: 1 } }))
  @ApiOperation({ summary: "Extract participant text from DOCX, XLSX, or a locally OCR-processed image" })
  async extractSource(@UploadedFile() file: Express.Multer.File, @CurrentUser() user: AuthUserDto) {
    await this.service.assertPreviewAccess(user);
    return this.extraction.extract(file);
  }

  @Get("standards/:standardId")
  @ApiOperation({ summary: "Resolve one standard for participant import" })
  standard(
    @Param("standardId", new ParseUUIDPipe({ version: "4" })) standardId: string,
    @CurrentUser() user: AuthUserDto,
  ) {
    return this.service.standard(standardId, user);
  }

  @Post("preview")
  @ApiOperation({ summary: "Parse a participant name list without writes" })
  preview(@Body() input: ParticipantImportPreviewDto, @CurrentUser() user: AuthUserDto) {
    return this.service.preview(input, user);
  }

  @Post("commit")
  @ApiOperation({ summary: "Atomically save a versioned participant name list and import history" })
  commit(
    @Body() input: ParticipantImportCommitDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.commit(input, user, { actorUserId: user.id, ipAddress: request.ip || null });
  }

  @Get("standard-details/:standardId")
  @ApiOperation({ summary: "Load business standard detail with participant and exception sections" })
  standardDetail(
    @Param("standardId", new ParseUUIDPipe({ version: "4" })) standardId: string,
    @CurrentUser() user: AuthUserDto,
  ) {
    return this.business.standardBusinessDetail(standardId, user);
  }

  @Delete("standard-details/:standardId")
  @ApiOperation({ summary: "Delete a standard and its contract and participant-list facts" })
  deleteStandard(
    @Param("standardId", new ParseUUIDPipe({ version: "4" })) standardId: string,
    @Query() query: DeleteParticipantQueryDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.business.deleteStandard(
      standardId,
      query.version,
      user,
      { actorUserId: user.id, ipAddress: request.ip || null },
    );
  }

  @Delete("standard-details/:standardId/participants/:participantKey")
  @ApiOperation({ summary: "Remove one participant name from the current standard list" })
  deleteParticipant(
    @Param("standardId", new ParseUUIDPipe({ version: "4" })) standardId: string,
    @Param("participantKey") participantKey: string,
    @Query() query: DeleteParticipantQueryDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.business.deleteStandardParticipant(
      standardId,
      decodeURIComponent(participantKey),
      query.version,
      user,
      { actorUserId: user.id, ipAddress: request.ip || null },
    );
  }
}
