import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { AdminGuard } from "../admin/admin.guard";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { TrashRestoreDto, TrashPurgeDto } from "./dto/trash-action.dto";
import { TrashQueryDto } from "./dto/trash-query.dto";
import { TrashService } from "./trash.service";
import { ApiException } from "../../common/api.exception";

@ApiTags("admin-trash")
@ApiCookieAuth("cookieAuth")
@ApiForbiddenResponse({ description: "Administrator access required" })
@UseGuards(AuthGuard, AdminGuard)
@Controller("admin/trash")
export class TrashController {
  constructor(private readonly service: TrashService) {}

  @Get()
  @ApiOperation({ summary: "List soft-deleted resources (admin only)" })
  @ApiOkResponse({ description: "Paginated Trash items" })
  list(@Query() query: TrashQueryDto) { return this.service.list(query); }

  @Post(":resourceType/:id/restore")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Restore one Trash resource (admin only)" })
  restore(@Param("resourceType") resourceType: string, @Param("id") id: string, @Body() input: TrashRestoreDto, @CurrentUser() actor: AuthUserDto, @Req() request: AuthenticatedRequest) {
    return this.service.restore(this.resourceType(resourceType), id, input, { actorUserId: actor.id, ipAddress: request.ip || null });
  }

  @Post(":resourceType/:id/purge")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Permanently purge one Trash resource; irreversible" })
  purge(@Param("resourceType") resourceType: string, @Param("id") id: string, @Body() input: TrashPurgeDto, @CurrentUser() actor: AuthUserDto, @Req() request: AuthenticatedRequest) {
    return this.service.purge(this.resourceType(resourceType), id, input.confirmation, { actorUserId: actor.id, ipAddress: request.ip || null });
  }

  private resourceType(value: string) {
    if (value !== "table" && value !== "field" && value !== "record" && value !== "view" && value !== "attachment") {
      throw new ApiException(HttpStatus.NOT_FOUND, "TRASH_ITEM_NOT_FOUND", "回收站资源类型不受支持");
    }
    return value;
  }
}
