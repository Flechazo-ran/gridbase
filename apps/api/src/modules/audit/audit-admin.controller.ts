import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { AdminGuard } from "../admin/admin.guard";
import { AuthGuard } from "../auth/auth.guard";
import { AuditQueryDto } from "../trash/dto/audit-query.dto";
import { AuditAdminService } from "./audit-admin.service";

@ApiTags("admin-audit")
@ApiCookieAuth("cookieAuth")
@ApiForbiddenResponse({ description: "Administrator access required" })
@UseGuards(AuthGuard, AdminGuard)
@Controller("admin/audit-logs")
export class AuditAdminController {
  constructor(private readonly service: AuditAdminService) {}

  @Get()
  @ApiOperation({ summary: "List append-only audit logs (admin only)" })
  @ApiOkResponse({ description: "Paginated, redacted audit entries" })
  list(@Query() query: AuditQueryDto) { return this.service.list(query); }

  @Get(":auditLogId")
  @ApiOperation({ summary: "Get one redacted audit log (admin only)" })
  detail(@Param("auditLogId") id: string) { return this.service.detail(id); }
}
