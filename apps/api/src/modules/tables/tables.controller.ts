import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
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
import { CreateTableDto } from "./dto/create-table.dto";
import { ReorderTablesDto } from "./dto/reorder-tables.dto";
import { SetPrimaryFieldDto } from "./dto/set-primary-field.dto";
import {
  DeleteTableResponseDto,
  TableResponseDto,
} from "./dto/table-response.dto";
import { UpdateTableDto } from "./dto/update-table.dto";
import { TablesService } from "./tables.service";

@ApiTags("tables")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@UseGuards(AuthGuard)
@Controller("tables")
export class TablesController {
  constructor(private readonly tablesService: TablesService) {}

  @Get()
  @ApiOperation({ summary: "List active tables visible to the current user" })
  @ApiOkResponse({ type: TableResponseDto, isArray: true })
  list(@CurrentUser() user: AuthUserDto): Promise<TableResponseDto[]> {
    return this.tablesService.list(user);
  }

  @Get("by-slug/:slug")
  @ApiOperation({ summary: "Get active table metadata by its stable URL slug" })
  @ApiOkResponse({ type: TableResponseDto })
  getBySlug(
    @Param("slug") slug: string,
    @CurrentUser() user: AuthUserDto,
  ): Promise<TableResponseDto> {
    return this.tablesService.getBySlug(slug, user);
  }

  @Get(":tableId")
  @ApiOperation({ summary: "Get active table metadata with view permission" })
  @ApiOkResponse({ type: TableResponseDto })
  get(
    @Param("tableId") tableId: string,
    @CurrentUser() user: AuthUserDto,
  ): Promise<TableResponseDto> {
    return this.tablesService.get(tableId, user);
  }

  @Post()
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Create a table and its default primary field (admin only)" })
  @ApiForbiddenResponse({ description: "Administrator access required" })
  @ApiCreatedResponse({ type: TableResponseDto })
  create(
    @Body() input: CreateTableDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<TableResponseDto> {
    return this.tablesService.create(input, this.context(actor, request));
  }

  @Patch("reorder")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Replace the complete active-table order (admin only)" })
  @ApiOkResponse({ type: TableResponseDto, isArray: true })
  reorder(
    @Body() input: ReorderTablesDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<TableResponseDto[]> {
    return this.tablesService.reorder(input.tableIds, this.context(actor, request));
  }

  @Patch(":tableId/primary-field")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Set an active same-table primary field (admin only)" })
  @ApiOkResponse({ type: TableResponseDto })
  setPrimaryField(
    @Param("tableId") tableId: string,
    @Body() input: SetPrimaryFieldDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<TableResponseDto> {
    return this.tablesService.setPrimaryField(
      tableId,
      input.fieldId,
      this.context(actor, request),
    );
  }

  @Patch(":tableId")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Update table name or description (admin only)" })
  @ApiOkResponse({ type: TableResponseDto })
  update(
    @Param("tableId") tableId: string,
    @Body() input: UpdateTableDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<TableResponseDto> {
    return this.tablesService.update(
      tableId,
      input,
      this.context(actor, request),
    );
  }

  @Delete(":tableId")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Soft-delete a table while retaining permissions (admin only)" })
  @ApiOkResponse({ type: DeleteTableResponseDto })
  remove(
    @Param("tableId") tableId: string,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true }> {
    return this.tablesService.remove(tableId, this.context(actor, request));
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }
}
