import { HttpStatus, Injectable } from "@nestjs/common";
import chiSim from "@tesseract.js-data/chi_sim";
import ExcelJS from "exceljs";
import { fromBuffer } from "file-type";
import mammoth from "mammoth";
import { createWorker, OEM } from "tesseract.js";

import { ApiException } from "../../../common/api.exception";

const MAX_SOURCE_BYTES = 15 * 1024 * 1024;

export interface ParticipantSourceExtraction {
  source: "word" | "excel" | "image";
  rawText: string;
  confidence: number | null;
  needsReview: boolean;
  warnings: string[];
}

@Injectable()
export class ParticipantSourceExtractionService {
  async extract(file: Express.Multer.File): Promise<ParticipantSourceExtraction> {
    if (!file?.buffer?.length) throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_SOURCE_EMPTY", "请选择需要识别的文件");
    if (file.size > MAX_SOURCE_BYTES) throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "PARTICIPANT_SOURCE_TOO_LARGE", "参编名单来源文件不能超过 15 MB");
    const extension = file.originalname.toLocaleLowerCase().split(".").at(-1) ?? "";
    if (extension === "docx") return this.docx(file.buffer);
    if (extension === "xlsx") return this.xlsx(file.buffer);
    if (["png", "jpg", "jpeg", "webp"].includes(extension)) return this.image(file.buffer);
    throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_SOURCE_UNSUPPORTED", "仅支持 DOCX、XLSX、PNG、JPG/JPEG 和 WEBP");
  }

  private async docx(buffer: Buffer): Promise<ParticipantSourceExtraction> {
    const result = await mammoth.extractRawText({ buffer });
    const rawText = result.value.trim();
    if (!rawText) throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_SOURCE_EMPTY", "DOCX 中没有可识别文本");
    return { source: "word", rawText, confidence: null, needsReview: false, warnings: result.messages.map((message) => message.message) };
  }

  private async xlsx(buffer: Buffer): Promise<ParticipantSourceExtraction> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const lines: string[] = [];
    workbook.eachSheet((sheet) => sheet.eachRow((row) => {
      const cells = row.values as unknown[];
      const values = cells.slice(1).map((value) => {
        if (value && typeof value === "object" && "text" in value) return String((value as { text: unknown }).text ?? "").trim();
        return String(value ?? "").trim();
      }).filter(Boolean);
      if (values.length > 0) lines.push(values.join("、"));
    }));
    const rawText = lines.join("\n").trim();
    if (!rawText) throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_SOURCE_EMPTY", "XLSX 中没有可识别文本");
    return { source: "excel", rawText, confidence: null, needsReview: false, warnings: [] };
  }

  private async image(buffer: Buffer): Promise<ParticipantSourceExtraction> {
    const detected = await fromBuffer(buffer);
    if (!detected || !["image/png", "image/jpeg", "image/webp"].includes(detected.mime)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_IMAGE_INVALID", "图片内容与支持的 PNG、JPG/JPEG 或 WEBP 格式不符");
    }
    const worker = await createWorker(chiSim.code, OEM.LSTM_ONLY, {
      langPath: chiSim.langPath,
      gzip: chiSim.gzip,
      cacheMethod: "none",
    });
    try {
      const result = await worker.recognize(buffer);
      const rawText = result.data.text.trim();
      if (!rawText) throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_OCR_EMPTY", "图片中没有识别到文字");
      const confidence = Number(result.data.confidence.toFixed(1));
      return {
        source: "image",
        rawText,
        confidence,
        needsReview: confidence < 85,
        warnings: confidence < 85 ? ["OCR 置信度较低，请核对识别文本后再预览导入"] : [],
      };
    } finally {
      await worker.terminate();
    }
  }
}
