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
  UseGuards,
} from "@nestjs/common";
import {
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { BatchDeleteRecordsDto } from "./dto/batch-delete-records.dto";
import { BatchWriteRecordsDto } from "./dto/batch-write-records.dto";
import { CreateRecordDto } from "./dto/create-record.dto";
import { DeleteRecordQueryDto } from "./dto/delete-record.dto";
import { ListRecordsDto } from "./dto/list-records.dto";
import {
  BatchDeleteRecordsResponseDto,
  BatchWriteRecordsResponseDto,
  RecordSummaryResponseDto,
  DeleteRecordResponseDto,
  RecordListResponseDto,
  RecordResponseDto,
} from "./dto/record-response.dto";
import { UpdateCellDto } from "./dto/update-cell.dto";
import { UpdateRecordDto } from "./dto/update-record.dto";
import {
  assertSafeBatchWriteBody,
  assertSafeRecordBody,
  assertSafeRecordData,
} from "./dto/record-data.transform";
import { RecordsService } from "./records.service";

@ApiTags("records")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@ApiForbiddenResponse({ description: "Insufficient table permission" })
@UseGuards(AuthGuard)
@Controller()
export class RecordsController {
  constructor(private readonly recordsService: RecordsService) {}

  @Get("tables/:tableId/records/summary")
  @ApiOperation({ summary: "Aggregate all active record values for table summary metrics (view)" })
  @ApiOkResponse({ type: RecordSummaryResponseDto })
  summary(
    @Param("tableId") tableId: string,
    @CurrentUser() user: AuthUserDto,
  ): Promise<RecordSummaryResponseDto> {
    return this.recordsService.summary(tableId, user);
  }

  @Get("tables/:tableId/records")
  @ApiOperation({ summary: "List active Records with stable offset pagination (view)" })
  @ApiOkResponse({ type: RecordListResponseDto })
  list(
    @Param("tableId") tableId: string,
    @Query() query: ListRecordsDto,
    @CurrentUser() user: AuthUserDto,
  ): Promise<RecordListResponseDto> {
    return this.recordsService.list(tableId, query, user);
  }

  @Post("tables/:tableId/records")
  @ApiOperation({ summary: "Create a Record from Field UUID keyed data (edit)" })
  @ApiCreatedResponse({ type: RecordResponseDto })
  create(
    @Param("tableId") tableId: string,
    @Body() input: CreateRecordDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<RecordResponseDto> {
    assertSafeRecordBody(request.rawBody);
    assertSafeRecordData(request.body?.data);
    return this.recordsService.create(tableId, input, user, this.context(user, request));
  }

  @Post("tables/:tableId/records/batch-delete")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Atomically soft-delete up to 500 versioned Records (manage)" })
  @ApiOkResponse({ type: BatchDeleteRecordsResponseDto })
  @ApiConflictResponse({ description: "RECORD_VERSION_CONFLICT" })
  batchDelete(
    @Param("tableId") tableId: string,
    @Body() input: BatchDeleteRecordsDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<BatchDeleteRecordsResponseDto> {
    return this.recordsService.batchDelete(
      tableId,
      input,
      user,
      this.context(user, request),
    );
  }

  @Post("tables/:tableId/records/batch-write")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Atomically update and create versioned Records for a Grid paste (edit)",
  })
  @ApiOkResponse({ type: BatchWriteRecordsResponseDto })
  @ApiConflictResponse({
    description: "RECORD_VERSION_CONFLICT or UNIQUE_FIELD_CONFLICT; all changes roll back",
  })
  batchWrite(
    @Param("tableId") tableId: string,
    @Body() input: BatchWriteRecordsDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<BatchWriteRecordsResponseDto> {
    assertSafeBatchWriteBody(request.rawBody);
    return this.recordsService.batchWrite(
      tableId,
      input,
      user,
      this.context(user, request),
    );
  }

  @Get("records/:recordId")
  @ApiOperation({ summary: "Get one active Record (view)" })
  @ApiOkResponse({ type: RecordResponseDto })
  get(
    @Param("recordId") recordId: string,
    @CurrentUser() user: AuthUserDto,
  ): Promise<RecordResponseDto> {
    return this.recordsService.get(recordId, user);
  }

  @Patch("records/:recordId")
  @ApiOperation({ summary: "Merge a versioned multi-field Record patch (edit)" })
  @ApiOkResponse({ type: RecordResponseDto })
  @ApiConflictResponse({ description: "RECORD_VERSION_CONFLICT or UNIQUE_FIELD_CONFLICT" })
  update(
    @Param("recordId") recordId: string,
    @Body() input: UpdateRecordDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<RecordResponseDto> {
    assertSafeRecordBody(request.rawBody);
    assertSafeRecordData(request.body?.data);
    return this.recordsService.update(recordId, input, user, this.context(user, request));
  }

  @Patch("records/:recordId/cells/:fieldId")
  @ApiOperation({ summary: "Update or clear one versioned cell (edit)" })
  @ApiOkResponse({ type: RecordResponseDto })
  @ApiConflictResponse({ description: "RECORD_VERSION_CONFLICT or UNIQUE_FIELD_CONFLICT" })
  updateCell(
    @Param("recordId") recordId: string,
    @Param("fieldId") fieldId: string,
    @Body() input: UpdateCellDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<RecordResponseDto> {
    return this.recordsService.updateCell(
      recordId,
      fieldId,
      input,
      user,
      this.context(user, request),
    );
  }

  @Patch("tables/:tableId/derived-records/:recordId/cells/:fieldId")
  @ApiOperation({ summary: "Update one editable derived cell by its source contract record (edit)" })
  @ApiOkResponse({ type: RecordResponseDto })
  @ApiConflictResponse({ description: "RECORD_VERSION_CONFLICT or DERIVED_FIELD_READ_ONLY" })
  updateDerivedCell(
    @Param("tableId") tableId: string,
    @Param("recordId") recordId: string,
    @Param("fieldId") fieldId: string,
    @Body() input: UpdateCellDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<RecordResponseDto> {
    return this.recordsService.updateDerivedCell(
      tableId,
      recordId,
      fieldId,
      input,
      user,
      this.context(user, request),
    );
  }

  @Delete("records/:recordId")
  @ApiOperation({ summary: "Soft-delete one versioned Record (manage)" })
  @ApiOkResponse({ type: DeleteRecordResponseDto })
  @ApiConflictResponse({ description: "RECORD_VERSION_CONFLICT" })
  remove(
    @Param("recordId") recordId: string,
    @Query() query: DeleteRecordQueryDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true }> {
    return this.recordsService.remove(
      recordId,
      query.version,
      user,
      this.context(user, request),
    );
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }
}
