import { Module } from "@nestjs/common";

import { PrismaModule } from "../database/prisma.module";
import { BusinessBootstrapService } from "./business-bootstrap.service";

@Module({ imports: [PrismaModule], providers: [BusinessBootstrapService], exports: [BusinessBootstrapService] })
export class BusinessBootstrapModule {}
