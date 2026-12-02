import { Body, Controller, Get, Post, Req, UseGuards } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { AdminGuard } from "../../admin/admin.guard";
import { AuthGuard } from "../../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../../auth/auth.types";
import { CurrentUser } from "../../auth/current-user.decorator";
import { CustomerContractStandardConfigService } from "./business-config.service";
import { CustomerContractStandardService } from "./customer-contract-standard.service";
import { ParticipantCommitDto, ParticipantPreviewDto, ParticipantRematchDto } from "./dto/business.dto";

@ApiTags("business-customer-contract-standard")
@ApiCookieAuth("cookieAuth")
@UseGuards(AuthGuard)
@Controller("business/customer-contract-standard")
export class CustomerContractStandardController {
  constructor(
    private readonly config: CustomerContractStandardConfigService,
    private readonly service: CustomerContractStandardService,
  ) {}

  @Get("configuration/status")
  @ApiOperation({ summary: "Verify the customer-contract and standard-participation business configuration" })
  status(@CurrentUser() user: AuthUserDto) { return this.service.status(user); }

  @Post("configuration/apply")
  @UseGuards(AdminGuard)
  @ApiOperation({ summary: "Apply the metadata-only business manifest through generic services" })
  apply(@CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) { return this.config.apply(user.id, request.ip || null); }

  @Post("participants/preview")
  preview(@Body() input: ParticipantPreviewDto, @CurrentUser() user: AuthUserDto) { return this.service.preview(input, user); }

  @Post("participants/commit")
  commit(@Body() input: ParticipantCommitDto, @CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) { return this.service.commit(input, user, this.context(user, request)); }

  @Post("participants/rematch")
  rematch(@Body() input: ParticipantRematchDto, @CurrentUser() user: AuthUserDto, @Req() request: AuthenticatedRequest) { return this.service.rematch(input, user, this.context(user, request)); }

  private context(user: AuthUserDto, request: AuthenticatedRequest) { return { actorUserId: user.id, ipAddress: request.ip || null }; }
}
