import JSZip from "jszip";

import { MAX_ATTACHMENT_FILE_BYTES, MAX_ATTACHMENT_REQUEST_BYTES } from "./attachment.constants";
import {
  assertAttachmentFileSize,
  assertAttachmentRequestSize,
  AttachmentFileValidator,
} from "./attachment-file-validator";

const padded = (header: Buffer): Buffer => Buffer.concat([header, Buffer.alloc(4096)]);
const PNG = padded(Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
const JPEG = padded(Buffer.from("ffd8ffe000104a4649460001", "hex"));
const GIF = padded(Buffer.from("GIF89a", "ascii"));
const WEBP = padded(Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4), Buffer.from("WEBPVP8 ", "ascii")]));
const PDF = padded(Buffer.from("%PDF-1.7\n", "ascii"));
const RAR = padded(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]));
const SEVEN_ZIP = padded(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]));

async function openXml(prefix: "word" | "xl" | "ppt"): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", "<Types/>");
  zip.file(`${prefix}/document.xml`, "<document/>");
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("AttachmentFileValidator", () => {
  const validator = new AttachmentFileValidator();

  async function validate(filename: string, mimetype: string, buffer: Buffer) {
    return validator.validate({ originalname: filename, mimetype, buffer });
  }

  it.each([
    ["document.pdf", "application/pdf", PDF],
    ["image.png", "image/png", PNG],
    ["image.jpg", "image/jpeg", JPEG],
    ["image.webp", "image/webp", WEBP],
    ["image.gif", "image/gif", GIF],
    ["notes.txt", "text/plain", Buffer.from("plain text")],
    ["rows.csv", "text/csv", Buffer.from("name,value\nalpha,1\n")],
    ["readme.md", "text/markdown", Buffer.from("# Heading")],
    ["data.json", "application/json", Buffer.from('{"ok":true}')],
    ["data.xml", "application/xml", Buffer.from("<root/>")],
  ])("accepts an allowlisted %s with matching content", async (filename, mimetype, buffer) => {
    await expect(validate(filename, mimetype, buffer)).resolves.toMatchObject({
      originalName: filename,
      mimeType: mimetype,
      size: buffer.length,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("accepts valid DOCX, XLSX, PPTX, and generic ZIP packages", async () => {
    const docx = await openXml("word");
    const xlsx = await openXml("xl");
    const pptx = await openXml("ppt");
    await expect(validate("file.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx)).resolves.toBeDefined();
    await expect(validate("file.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx)).resolves.toBeDefined();
    await expect(validate("file.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", pptx)).resolves.toBeDefined();
    await expect(validate("file.zip", "application/zip", docx)).resolves.toBeDefined();
    await expect(validate("renamed.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx))
      .rejects.toMatchObject({ response: { code: "FILE_TYPE_MISMATCH" } });
  });

  it("accepts RAR and 7Z only when their signatures match", async () => {
    await expect(validate("archive.rar", "application/vnd.rar", RAR)).resolves.toBeDefined();
    await expect(validate("archive.7z", "application/x-7z-compressed", SEVEN_ZIP)).resolves.toBeDefined();
    await expect(validate("fake.rar", "application/vnd.rar", SEVEN_ZIP))
      .rejects.toMatchObject({ response: { code: "FILE_TYPE_MISMATCH" } });
    await expect(validate("fake.7z", "application/x-7z-compressed", RAR))
      .rejects.toMatchObject({ response: { code: "FILE_TYPE_MISMATCH" } });
  });

  it("allows exactly 100 MB and rejects the first byte over using metadata only", () => {
    expect(() => assertAttachmentFileSize(MAX_ATTACHMENT_FILE_BYTES)).not.toThrow();
    expect(() => assertAttachmentFileSize(MAX_ATTACHMENT_FILE_BYTES + 1))
      .toThrow(expect.objectContaining({ response: expect.objectContaining({ code: "FILE_TOO_LARGE" }) }));
  });

  it("bounds a multi-file request using size metadata only", () => {
    expect(() => assertAttachmentRequestSize([MAX_ATTACHMENT_FILE_BYTES, MAX_ATTACHMENT_FILE_BYTES])).not.toThrow();
    expect(() => assertAttachmentRequestSize([MAX_ATTACHMENT_REQUEST_BYTES, 1]))
      .toThrow(expect.objectContaining({ response: expect.objectContaining({
        code: "FILE_TOO_LARGE",
        details: { maxRequestBytes: MAX_ATTACHMENT_REQUEST_BYTES },
      }) }));
  });

  it("rejects empty, binary-text, fake-signature, and MIME-mismatched files", async () => {
    const cases: Array<Promise<unknown>> = [
      validate("empty.txt", "text/plain", Buffer.alloc(0)),
      validate("binary.txt", "text/plain", Buffer.from([0x61, 0, 0x62])),
      validate("fake.pdf", "application/pdf", Buffer.from("not a pdf")),
      validate("fake.png", "image/png", Buffer.from("not a png")),
      validate("image.png", "application/pdf", PNG),
    ];
    const expected = ["FILE_EMPTY", "FILE_TYPE_MISMATCH", "FILE_TYPE_MISMATCH", "FILE_TYPE_MISMATCH", "FILE_TYPE_MISMATCH"];
    for (const [index, operation] of cases.entries()) {
      await expect(operation).rejects.toMatchObject({ response: { code: expected[index] } });
    }
  });

  it.each(["source.ts", "model.step", "unknown.custom"])(
    "accepts ordinary binary type %s without an extension allowlist",
    async (filename) => {
      await expect(validate(filename, "application/octet-stream", Buffer.from("content")))
        .resolves.toMatchObject({ originalName: filename, mimeType: "application/octet-stream" });
    },
  );

  it("bounds and sanitizes untrusted display filenames without using them as paths", async () => {
    await expect(validate(`${"a".repeat(256)}.txt`, "text/plain", Buffer.from("x")))
      .rejects.toMatchObject({ response: { code: "FILE_NAME_TOO_LONG" } });
    await expect(validate('../../evil"\r\nX-Test: injected.txt', "text/plain", Buffer.from("safe")))
      .resolves.toMatchObject({ originalName: '.._.._evil"__X-Test: injected.txt' });
  });
});
