import { Injectable, Logger, OnModuleInit } from "@nestjs/common";

import { AttachmentStorageService } from "./attachment-storage.service";
import { AttachmentsRepository } from "./attachments.repository";

@Injectable()
export class AttachmentMaintenanceService implements OnModuleInit {
  private readonly logger = new Logger(AttachmentMaintenanceService.name);

  constructor(
    private readonly repository: AttachmentsRepository,
    private readonly storage: AttachmentStorageService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.storage.cleanupExpiredTempFiles();
      const known = new Set(await this.repository.listStoredPaths());
      const knownAttachmentIds = new Set((await this.repository.listStoredAttachments()).map((attachment) => attachment.id));
      await this.storage.reconcileStagedPurges(knownAttachmentIds);
      const removed = await this.storage.cleanupOrphanFiles(known);
      if (removed > 0) this.logger.log(`Removed ${removed} expired unreferenced attachment file(s)`);
    } catch {
      this.logger.error("Attachment maintenance could not complete");
    }
  }
}
