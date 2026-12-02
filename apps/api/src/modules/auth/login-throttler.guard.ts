import { HttpStatus, Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";

import { ApiException } from "../../common/api.exception";

@Injectable()
export class LoginThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(): Promise<void> {
    throw new ApiException(
      HttpStatus.TOO_MANY_REQUESTS,
      "TOO_MANY_LOGIN_ATTEMPTS",
      "登录尝试过于频繁，请稍后再试",
    );
  }
}
