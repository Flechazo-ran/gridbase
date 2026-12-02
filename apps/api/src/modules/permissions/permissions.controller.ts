import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { AdminGuard } from "../admin/admin.guard";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import {
  PermissionMatrixResponseDto,
  ReplacePermissionsDto,
} from "./dto/permission.dto";
import { PermissionService } from "./permissions.service";

@ApiTags("permissions")
@ApiSecurity("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@ApiForbiddenResponse({ description: "Administrator access required" })
@UseGuards(AuthGuard, AdminGuard)
@Controller("users/:userId/permissions")
export class PermissionsController {
  constructor(private readonly permissionService: PermissionService) {}

  @Get()
  @ApiOperation({ summary: "Get the complete active-table permission matrix (admin only)" })
  @ApiOkResponse({ type: PermissionMatrixResponseDto })
  get(@Param("userId") userId: string): Promise<PermissionMatrixResponseDto> {
    return this.permissionService.getPermissionMatrix(userId);
  }

  @Put()
  @ApiOperation({
    summary: "Transactionally replace all active-table permissions (admin only)",
    description: "Permissions omitted from the request are revoked by deleting their grant rows.",
  })
  @ApiOkResponse({ type: PermissionMatrixResponseDto })
  replace(
    @Param("userId") userId: string,
    @Body() input: ReplacePermissionsDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<PermissionMatrixResponseDto> {
    return this.permissionService.replacePermissions(userId, input.permissions, {
      actorUserId: actor.id,
      ipAddress: request.ip || null,
    });
  }
}
