import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from "@nestjs/common";

import { getAuthConfig } from "../../config/auth.config";
import { getSessionCookie } from "./auth-cookie";
import { AuthService } from "./auth.service";
import type { AuthenticatedRequest } from "./auth.types";

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly config = getAuthConfig();

  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const identity = await this.authService.authenticate(
      getSessionCookie(request, this.config.cookieName),
    );
    request.user = identity.user;
    request.authSession = identity.session;
    return true;
  }
}
