import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { Response } from "express";

import { getAuthConfig } from "../../config/auth.config";
import { getSessionCookie, getSessionCookieOptions } from "./auth-cookie";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import type { AuthenticatedRequest } from "./auth.types";
import { AuthUserDto } from "./auth.types";
import { CurrentUser } from "./current-user.decorator";
import { ChangePasswordDto } from "./dto/change-password.dto";
import { LoginDto } from "./dto/login.dto";
import { LoginThrottlerGuard } from "./login-throttler.guard";

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  private readonly config = getAuthConfig();

  constructor(private readonly authService: AuthService) {}

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(LoginThrottlerGuard)
  @ApiOperation({ summary: "Create a database-backed login session" })
  @ApiBody({ type: LoginDto })
  @ApiOkResponse({ type: AuthUserDto })
  @ApiUnauthorizedResponse({ description: "Invalid username or password" })
  async login(
    @Body() input: LoginDto,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthUserDto> {
    const result = await this.authService.login(
      input.username,
      input.password,
      this.getSessionMetadata(request),
    );
    response.cookie(
      this.config.cookieName,
      result.sessionToken,
      getSessionCookieOptions(this.config, result.expiresAt),
    );
    return result.user;
  }

  @Get("me")
  @UseGuards(AuthGuard)
  @ApiSecurity("cookieAuth")
  @ApiOperation({ summary: "Return the authenticated user" })
  @ApiOkResponse({ type: AuthUserDto })
  getMe(@CurrentUser() user: AuthUserDto): AuthUserDto {
    return user;
  }

  @Post("change-password")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  @ApiSecurity("cookieAuth")
  @ApiOperation({ summary: "Change password and rotate all user sessions" })
  @ApiOkResponse({ type: AuthUserDto })
  async changePassword(
    @CurrentUser() user: AuthUserDto,
    @Body() input: ChangePasswordDto,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthUserDto> {
    const result = await this.authService.changePassword(
      user.id,
      input.currentPassword,
      input.newPassword,
      this.getSessionMetadata(request),
    );
    response.clearCookie(this.config.cookieName, getSessionCookieOptions(this.config));
    return result.user;
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiSecurity("cookieAuth")
  @ApiOperation({ summary: "Revoke the current session and clear its cookie" })
  @ApiNoContentResponse()
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logout(
      getSessionCookie(request, this.config.cookieName),
    );
    response.clearCookie(
      this.config.cookieName,
      getSessionCookieOptions(this.config),
    );
  }

  private getSessionMetadata(request: AuthenticatedRequest): {
    ipAddress: string | null;
    userAgent: string | null;
  } {
    return {
      ipAddress: request.ip || null,
      userAgent: request.get("user-agent") ?? null,
    };
  }
}
