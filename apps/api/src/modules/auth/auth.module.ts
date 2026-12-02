import { Module } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";

import { getAuthConfig } from "../../config/auth.config";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthRepository } from "./auth.repository";
import { AuthService } from "./auth.service";
import { LoginThrottlerGuard } from "./login-throttler.guard";

const authConfig = getAuthConfig();

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: "login",
        ttl: authConfig.loginRateWindowMs,
        limit: authConfig.loginRateLimit,
      },
    ]),
  ],
  controllers: [AuthController],
  providers: [
    AuthRepository,
    AuthService,
    AuthGuard,
    LoginThrottlerGuard,
  ],
  exports: [
    AuthRepository,
    AuthService,
    AuthGuard,
  ],
})
export class AuthModule {}
