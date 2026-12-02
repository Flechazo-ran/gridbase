import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { AuthGuard } from "../auth/auth.guard";
import type { AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { RelationOptionsQueryDto } from "./dto/relation-options-query.dto";
import { RelationOptionsResponseDto } from "./dto/relation-options-response.dto";
import { RelationsService } from "./relations.service";

@ApiTags("relations")
@ApiCookieAuth("cookieAuth")
@UseGuards(AuthGuard)
@Controller()
export class RelationsController {
  constructor(private readonly relations: RelationsService) {}

  @Get("fields/:fieldId/relation-options")
  @ApiOperation({ summary: "Search active relation target Records with source and target view permission" })
  @ApiOkResponse({ type: RelationOptionsResponseDto })
  options(@Param("fieldId") fieldId: string, @Query() query: RelationOptionsQueryDto, @CurrentUser() user: AuthUserDto) {
    return this.relations.options(
      fieldId,
      query.search || undefined,
      query.limit,
      query.offset,
      query.includeRecordIds,
      user,
    );
  }
}
