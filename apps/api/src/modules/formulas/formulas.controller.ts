import { Body, Controller, HttpCode, HttpStatus, Post, Param, Req, UseGuards } from "@nestjs/common";
import { ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

import { AdminGuard } from "../admin/admin.guard";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest, AuthUserDto } from "../auth/auth.types";
import { CurrentUser } from "../auth/current-user.decorator";
import { FieldsRepository } from "../fields/fields.repository";
import { FormulaMetadataService } from "./formula-metadata.service";
import { ValidateFormulaDto } from "./dto/validate-formula.dto";

@ApiTags("formulas")
@ApiCookieAuth("cookieAuth")
@UseGuards(AuthGuard, AdminGuard)
@Controller()
export class FormulasController {
  constructor(
    private readonly metadata: FormulaMetadataService,
    private readonly fields: FieldsRepository,
  ) {}

  @Post("tables/:tableId/formulas/validate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Validate a Formula definition without writing metadata (admin only)" })
  @ApiOkResponse({ description: "Validated dependencies and result type" })
  @ApiForbiddenResponse({ description: "Administrator access required" })
  async validate(
    @Param("tableId") tableId: string,
    @Body() input: ValidateFormulaDto,
    @CurrentUser() user: AuthUserDto,
    @Req() request: AuthenticatedRequest,
  ) {
    void user;
    void request;
    return this.fields.transaction(async (transaction) => {
      const result = await this.metadata.validate(tableId, input.config, input.fieldId, transaction);
      return {
        valid: true as const,
        dependencies: result.dependencyFields.map((field) => ({ fieldId: field.id, fieldName: field.name, fieldType: field.fieldType })),
        resultType: result.config.resultType,
      };
    });
  }
}
