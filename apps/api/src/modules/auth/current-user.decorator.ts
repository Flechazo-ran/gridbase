import { ExecutionContext, createParamDecorator } from "@nestjs/common";

import type { AuthenticatedRequest, AuthUserDto } from "./auth.types";

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUserDto => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) {
      throw new Error("CurrentUser requires AuthGuard");
    }
    return request.user;
  },
);
