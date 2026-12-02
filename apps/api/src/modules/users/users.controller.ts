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
import type { AuthenticatedRequest } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import type { AuthUserDto } from "../auth/auth.types";
import { CreateUserDto } from "./dto/create-user.dto";
import { ListUsersQueryDto } from "./dto/list-users-query.dto";
import { ResetPasswordDto } from "./dto/reset-password.dto";
import { UpdateUserDto } from "./dto/update-user.dto";
import { UserResponseDto } from "./dto/user-response.dto";
import { UsersService } from "./users.service";

@ApiTags("users")
@ApiCookieAuth("cookieAuth")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@ApiForbiddenResponse({ description: "Administrator access required" })
@UseGuards(AuthGuard, AdminGuard)
@Controller("users")
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ApiOperation({ summary: "List active and disabled users (admin only)" })
  @ApiOkResponse({ type: UserResponseDto, isArray: true })
  list(@Query() query: ListUsersQueryDto): Promise<UserResponseDto[]> {
    return this.usersService.list(query);
  }

  @Post()
  @ApiOperation({ summary: "Create a normal user with username@itest as the default password" })
  @ApiCreatedResponse({ type: UserResponseDto })
  create(
    @Body() input: CreateUserDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<UserResponseDto> {
    return this.usersService.create(input, this.context(actor, request));
  }

  @Patch(":userId")
  @ApiOperation({ summary: "Update a user's display name or status (admin only)" })
  @ApiOkResponse({ type: UserResponseDto })
  update(
    @Param("userId") userId: string,
    @Body() input: UpdateUserDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<UserResponseDto> {
    return this.usersService.update(userId, input, this.context(actor, request));
  }

  @Post(":userId/reset-password")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Reset a user's password and revoke every active session (admin only)" })
  @ApiOkResponse({ type: UserResponseDto })
  resetPassword(
    @Param("userId") userId: string,
    @Body() _input: ResetPasswordDto,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<UserResponseDto> {
    return this.usersService.resetPassword(
      userId,
      this.context(actor, request),
    );
  }

  @Delete(":userId")
  @ApiOperation({ summary: "Soft-delete a normal user and revoke every active session (admin only)" })
  @ApiOkResponse({ schema: { example: { success: true } } })
  remove(
    @Param("userId") userId: string,
    @CurrentUser() actor: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true }> {
    return this.usersService.remove(userId, this.context(actor, request));
  }

  private context(actor: AuthUserDto, request: AuthenticatedRequest) {
    return { actorUserId: actor.id, ipAddress: request.ip || null };
  }
}
