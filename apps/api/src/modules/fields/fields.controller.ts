import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { AdminGuard } from "../admin/admin.guard";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { CreateFieldDto } from "./dto/create-field.dto";
import {
  CreateFieldOptionDto,
  ReorderFieldOptionsDto,
  UpdateFieldOptionDto,
} from "./dto/field-option.dto";
import {
  DeleteFieldResponseDto,
  FieldOptionResponseDto,
  FieldResponseDto,
} from "./dto/field-response.dto";
import { ReorderFieldsDto } from "./dto/reorder-fields.dto";
import { ListFieldsQueryDto } from "./dto/list-fields-query.dto";
import { UpdateFieldDto } from "./dto/update-field.dto";
import { FieldsService } from "./fields.service";

@ApiTags("fields", "field-options")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@UseGuards(AuthGuard)
@Controller()
export class FieldsController {
  constructor(private readonly fieldsService: FieldsService) {}

  @Get("tables/:tableId/fields")
  @ApiOperation({ summary: "List active fields with view permission" })
  @ApiOkResponse({ type: FieldResponseDto, isArray: true })
  list(
    @Param("tableId") tableId: string,
    @Query() query: ListFieldsQueryDto,
    @CurrentUser() user: AuthUserDto,
  ): Promise<FieldResponseDto[]> {
    return this.fieldsService.list(tableId, user, query.includeDeletedOptions);
  }

  @Post("tables/:tableId/fields")
  @UseGuards(AdminGuard)
  @ApiForbiddenResponse({ description: "Administrator access required" })
  @ApiOperation({ summary: "Create one available Field, including Relation/Formula/Lookup/Rollup (admin only)" })
  @ApiCreatedResponse({ type: FieldResponseDto })
  create(
    @Param("tableId") tableId: string,
    @Body() input: CreateFieldDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FieldResponseDto> {
    return this.fieldsService.create(
      tableId,
      input,
      this.context(actor, request),
    );
  }

  @Patch("tables/:tableId/fields/reorder")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Replace the complete active-field order (admin only)" })
  @ApiOkResponse({ type: FieldResponseDto, isArray: true })
  reorderFields(
    @Param("tableId") tableId: string,
    @Body() input: ReorderFieldsDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FieldResponseDto[]> {
    return this.fieldsService.reorder(
      tableId,
      input.fieldIds,
      this.context(actor, request),
    );
  }

  @Patch("fields/:fieldId")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Update field metadata and an unused field type (admin only)" })
  @ApiOkResponse({ type: FieldResponseDto })
  update(
    @Param("fieldId") fieldId: string,
    @Body() input: UpdateFieldDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FieldResponseDto> {
    return this.fieldsService.update(
      fieldId,
      input,
      this.context(actor, request),
    );
  }

  @Delete("fields/:fieldId")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Soft-delete an unreferenced non-primary field (admin only)" })
  @ApiOkResponse({ type: DeleteFieldResponseDto })
  remove(
    @Param("fieldId") fieldId: string,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true }> {
    return this.fieldsService.remove(fieldId, this.context(actor, request));
  }

  @Get("fields/:fieldId/options")
  @ApiOperation({ summary: "List active options for a select field with view permission" })
  @ApiOkResponse({ type: FieldOptionResponseDto, isArray: true })
  listOptions(
    @Param("fieldId") fieldId: string,
    @CurrentUser() user: AuthUserDto,
  ): Promise<FieldOptionResponseDto[]> {
    return this.fieldsService.listOptions(fieldId, user);
  }

  @Post("fields/:fieldId/options")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Create a select-field option (admin only)" })
  @ApiCreatedResponse({ type: FieldOptionResponseDto })
  createOption(
    @Param("fieldId") fieldId: string,
    @Body() input: CreateFieldOptionDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FieldOptionResponseDto> {
    return this.fieldsService.createOption(
      fieldId,
      input,
      this.context(actor, request),
    );
  }

  @Patch("fields/:fieldId/options/reorder")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Replace the complete active-option order (admin only)" })
  @ApiOkResponse({ type: FieldOptionResponseDto, isArray: true })
  reorderOptions(
    @Param("fieldId") fieldId: string,
    @Body() input: ReorderFieldOptionsDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FieldOptionResponseDto[]> {
    return this.fieldsService.reorderOptions(
      fieldId,
      input.optionIds,
      this.context(actor, request),
    );
  }

  @Patch("field-options/:optionId")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Update a field option label or color (admin only)" })
  @ApiOkResponse({ type: FieldOptionResponseDto })
  updateOption(
    @Param("optionId") optionId: string,
    @Body() input: UpdateFieldOptionDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<FieldOptionResponseDto> {
    return this.fieldsService.updateOption(
      optionId,
      input,
      this.context(actor, request),
    );
  }

  @Delete("field-options/:optionId")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Soft-delete a field option (admin only)" })
  @ApiOkResponse({ type: DeleteFieldResponseDto })
  removeOption(
    @Param("optionId") optionId: string,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true }> {
    return this.fieldsService.removeOption(
      optionId,
      this.context(actor, request),
    );
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }
}
