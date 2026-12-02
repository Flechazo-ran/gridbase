import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";

import { diskStorage } from "multer";

import {
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_ATTACHMENT_FILES_PER_REQUEST,
  attachmentTempRoot,
} from "./attachment.constants";

/** Multer owns only an opaque server-generated temporary name. */
export const attachmentMulterOptions = {
  storage: diskStorage({
    destination: (_request: unknown, _file: unknown, callback: (error: Error | null, destination: string) => void) => {
      const root = attachmentTempRoot();
      void mkdir(root, { recursive: true, mode: 0o700 })
        .then(() => callback(null, root))
        .catch((error: unknown) => callback(error instanceof Error ? error : new Error("storage unavailable"), root));
    },
    filename: (_request: unknown, _file: unknown, callback: (error: Error | null, filename: string) => void) => {
      callback(null, randomUUID());
    },
  }),
  limits: {
    files: MAX_ATTACHMENT_FILES_PER_REQUEST,
    // Multer treats the configured byte count as an inclusive truncation point.
    // Let the validator receive max + 1 so an exact 100 MB file remains valid.
    fileSize: MAX_ATTACHMENT_FILE_BYTES + 1,
  },
};
