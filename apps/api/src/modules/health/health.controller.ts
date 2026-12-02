import { Controller, Get } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiTags } from "@nestjs/swagger";

export interface HealthResponse {
  service: "internal-multitable-api";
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
        service: "internal-multitable-api",
        status: "ok",
      },
    },
  })
  getHealth(): HealthResponse {
    return {
      service: "internal-multitable-api",
      status: "ok",
    };
  }
}

