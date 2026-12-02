import { Controller, Get } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

export interface HealthResponse {
  service: "gridbase-api";
  status: "ok";
}

@ApiTags("health")
@Controller("health")
export class HealthController {
  @Get()
  @ApiOperation({ summary: "Check API health" })
  @ApiOkResponse({
    schema: {
      example: {
        service: "gridbase-api",
        status: "ok",
      },
    },
  })
  getHealth(): HealthResponse {
    return {
      service: "gridbase-api",
      status: "ok",
    };
  }
}

