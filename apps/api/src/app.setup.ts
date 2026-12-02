import { ValidationPipe } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import express from "express";

import { ApiExceptionFilter } from "./common/api-exception.filter";
import { getAuthConfig } from "./config/auth.config";

function isSwaggerEnabled(): boolean {
  const rawValue = process.env.ENABLE_SWAGGER;
  if (rawValue === undefined || rawValue === "") {
    return process.env.NODE_ENV !== "production";
  }
  if (rawValue === "true") return true;
  if (rawValue === "false") return false;
  throw new Error("ENABLE_SWAGGER must be either true or false");
}

export function configureApp(app: INestApplication): void {
  const authConfig = getAuthConfig();
  app.setGlobalPrefix("api");
  app.use(
    express.json({
      limit: "2mb",
      verify: (request, _response, buffer) => {
        (request as typeof request & { rawBody?: Buffer }).rawBody = buffer;
      },
    }),
  );
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      whitelist: true,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableCors({
    credentials: true,
    origin: process.env.WEB_ORIGIN ?? "http://localhost:3100",
  });

  if (isSwaggerEnabled()) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle("Internal Multitable API")
      .setDescription("Internal multitable management API")
      .setVersion("0.1.0")
      .addCookieAuth(
        authConfig.cookieName,
        {
          type: "apiKey",
          in: "cookie",
          name: authConfig.cookieName,
          description: "Opaque database session cookie",
        },
        "cookieAuth",
      )
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup("api/docs", app, document);
  }
}
