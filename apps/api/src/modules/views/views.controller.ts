import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Req, UseGuards } from "@nestjs/common";
import { ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from "@nestjs/swagger";

import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { QueryRecordsDto, CreateViewDto, ReorderViewsDto, UpdateViewDto } from "./dto/view.dto";
import { RecordQueryService } from "./record-query.service";
import { ViewsService } from "./views.service";

@ApiTags("views")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@ApiForbiddenResponse({ description: "Requires table view or manage permission" })
@UseGuards(AuthGuard)
@Controller()
export class ViewsController {
  constructor(private readonly views: ViewsService, private readonly query: RecordQueryService) {}

  @Get("tables/:tableId/views")
  @ApiOperation({ summary: "List public active Grid Views (view)" })
  @ApiOkResponse({ description: "Active public View definitions" })
  list(@Param("tableId") tableId: string, @CurrentUser() user: AuthUserDto) {
    return this.views.list(tableId, user);
  }

  @Get("tables/:tableId/personal-view")
  @ApiOperation({ summary: "Get the current user's page-scoped personal View (view)" })
  personal(@Param("tableId") tableId: string, @CurrentUser() user: AuthUserDto) {
    return this.views.getPersonal(tableId, user);
  }

  @Put("tables/:tableId/personal-view")
  @ApiOperation({ summary: "Save the current user's page-scoped personal View (view)" })
  savePersonal(@Param("tableId") tableId: string, @Body() input: UpdateViewDto, @CurrentUser() user: AuthUserDto) {
    return this.views.savePersonal(tableId, input, user);
  }

  @Delete("tables/:tableId/personal-view")
  @ApiOperation({ summary: "Restore the current user's default page View (view)" })
  resetPersonal(@Param("tableId") tableId: string, @CurrentUser() user: AuthUserDto) {
    return this.views.resetPersonal(tableId, user);
  }

  @Post("tables/:tableId/views")
  @ApiOperation({ summary: "Create a public Grid View (manage)" })
  @ApiCreatedResponse({ description: "Created public View" })
  create(@Param("tableId") tableId: string, @Body() input: CreateViewDto, @CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) {
    return this.views.create(tableId, input, user, this.context(user, request));
  }

  @Patch("tables/:tableId/views/reorder")
  @ApiOperation({ summary: "Replace the complete active View order (manage)" })
  @ApiOkResponse({ description: "Reordered Views" })
  reorder(@Param("tableId") tableId: string, @Body() input: ReorderViewsDto, @CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) {
    return this.views.reorder(tableId, input, user, this.context(user, request));
  }

  @Post("tables/:tableId/records/query")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Run a bounded server-side search/filter/sort/group query (view)" })
  @ApiOkResponse({ description: "Server-paginated Records" })
  queryRecords(@Param("tableId") tableId: string, @Body() input: QueryRecordsDto, @CurrentUser() user: AuthUserDto) {
    return this.query.execute(tableId, input, user);
  }

  @Get("views/:viewId")
  @ApiOperation({ summary: "Get one public active Grid View (view)" })
  get(@Param("viewId") viewId: string, @CurrentUser() user: AuthUserDto) {
    return this.views.get(viewId, user);
  }

  @Patch("views/:viewId")
  @ApiOperation({ summary: "Transactionally replace a public View definition (manage)" })
  update(@Param("viewId") viewId: string, @Body() input: UpdateViewDto, @CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) {
    return this.views.update(viewId, input, user, this.context(user, request));
  }

  @Delete("views/:viewId")
  @ApiOperation({ summary: "Soft-delete a public Grid View unless it is the last View (manage)" })
  remove(@Param("viewId") viewId: string, @CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) {
    return this.views.remove(viewId, user, this.context(user, request));
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }
}
