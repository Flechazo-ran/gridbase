#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const origin = (process.env.PROXY_TEST_ORIGIN ?? "http://localhost:3080").replace(/\/$/, "");
const statePath = path.resolve(process.env.PROXY_TEST_STATE ?? "reports/production-proxy/fixture.json");
const mode = process.argv[2] ?? "create";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function responseError(response) {
  const body = await response.text();
  return `${response.status} ${response.statusText}: ${body.slice(0, 500)}`;
}

async function expectResponse(response, status = 200) {
  if (response.status !== status) throw new Error(await responseError(response));
  return response;
}

function sessionCookie(response) {
  const value = response.headers.get("set-cookie")?.split(";", 1)[0];
  if (!value) throw new Error("login response did not set a session cookie");
  return value;
}

async function login(username, password) {
  const response = await expectResponse(await fetch(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  }));
  return { cookie: sessionCookie(response), user: await response.json() };
}

async function changePassword(cookie, currentPassword, newPassword) {
  const response = await expectResponse(await fetch(`${origin}/api/auth/change-password`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ currentPassword, newPassword }),
  }));
  return sessionCookie(response);
}

async function api(cookie, route, init = {}, status = 200) {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  if (init.body && typeof init.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json");
  return expectResponse(await fetch(`${origin}/api${route}`, { ...init, headers }), status);
}

async function json(cookie, route, init = {}, status = 200) {
  return (await api(cookie, route, init, status)).json();
}

function attachmentFixtures() {
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n", "ascii"), Buffer.alloc(4096, 0x20)]);
  const text = Buffer.from("Production proxy attachment restore fixture\n", "utf8");
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082", "hex");
  const large = Buffer.alloc(20 * 1024 * 1024, 0x61);
  return [
    { name: "proxy-test.pdf", type: "application/pdf", bytes: pdf },
    { name: "proxy-test.txt", type: "text/plain", bytes: text },
    { name: "proxy-test.png", type: "image/png", bytes: png },
    { name: "proxy-test-20mb.txt", type: "text/plain", bytes: large },
  ];
}

async function createFixture() {
  const adminUsername = required("PROXY_TEST_ADMIN_USERNAME");
  const initialPassword = required("PROXY_TEST_ADMIN_INITIAL_PASSWORD");
  const adminPassword = required("PROXY_TEST_ADMIN_PASSWORD");
  const temporaryPassword = required("PROXY_TEST_USER_TEMP_PASSWORD");
  const userPassword = required("PROXY_TEST_USER_PASSWORD");
  const suffix = randomUUID().slice(0, 8);
  let admin = await login(adminUsername, initialPassword);
  if (admin.user.mustChangePassword) admin.cookie = await changePassword(admin.cookie, initialPassword, adminPassword);

  const table = await json(admin.cookie, "/tables", {
    method: "POST",
    body: JSON.stringify({ name: `Production Proxy Fixture ${suffix}` }),
  }, 201);
  const attachmentField = await json(admin.cookie, `/tables/${table.id}/fields`, {
    method: "POST",
    body: JSON.stringify({ name: "附件", fieldType: "attachment", config: { multiple: true, maxFiles: 10 } }),
  }, 201);
  const record = await json(admin.cookie, `/tables/${table.id}/records`, {
    method: "POST",
    body: JSON.stringify({ data: { [table.primaryFieldId]: "sanitized production proxy fixture" } }),
  }, 201);

  const files = attachmentFixtures();
  const upload = new FormData();
  upload.set("version", String(record.version));
  for (const file of files) upload.append("files", new Blob([file.bytes], { type: file.type }), file.name);
  const uploadStarted = performance.now();
  const uploaded = await json(admin.cookie, `/records/${record.id}/fields/${attachmentField.id}/attachments`, { method: "POST", body: upload });
  const uploadDurationMs = Math.round(performance.now() - uploadStarted);
  const attachmentValues = uploaded.attachments[attachmentField.id];
  if (attachmentValues.length !== files.length) throw new Error("attachment upload count mismatch");

  const expected = attachmentValues.map((item, index) => ({
    id: item.id,
    name: files[index].name,
    size: files[index].bytes.length,
    sha256: sha256(files[index].bytes),
    position: index,
  }));
  for (const [index, item] of expected.entries()) {
    const downloaded = Buffer.from(await (await api(admin.cookie, `/attachments/${item.id}/download`)).arrayBuffer());
    if (sha256(downloaded) !== item.sha256 || attachmentValues[index].position !== index) throw new Error(`attachment verification failed: ${item.name}`);
  }

  const lifecycle = new FormData();
  lifecycle.set("version", String(uploaded.version));
  lifecycle.append("files", new Blob([Buffer.from("remove restore purge")], { type: "text/plain" }), "proxy-lifecycle.txt");
  const lifecycleUploaded = await json(admin.cookie, `/records/${record.id}/fields/${attachmentField.id}/attachments`, { method: "POST", body: lifecycle });
  const lifecycleId = lifecycleUploaded.attachments[attachmentField.id].find((value) => value.name === "proxy-lifecycle.txt")?.id;
  if (!lifecycleId) throw new Error("lifecycle attachment missing");
  const removed = await json(admin.cookie, `/records/${record.id}/fields/${attachmentField.id}/attachments/${lifecycleId}?version=${lifecycleUploaded.version}`, { method: "DELETE" });
  const restored = await json(admin.cookie, `/admin/trash/attachment/${lifecycleId}/restore`, {
    method: "POST",
    body: JSON.stringify({ expectedRecordVersion: String(removed.version) }),
  });
  const removedAgain = await json(admin.cookie, `/records/${record.id}/fields/${attachmentField.id}/attachments/${lifecycleId}?version=${restored.version}`, { method: "DELETE" });
  void removedAgain;
  await json(admin.cookie, `/admin/trash/attachment/${lifecycleId}/purge`, {
    method: "POST",
    body: JSON.stringify({ confirmation: "PERMANENT_DELETE" }),
  });
  await api(admin.cookie, `/attachments/${lifecycleId}/download`, {}, 404);

  const csv = Buffer.from(await (await api(admin.cookie, `/tables/${table.id}/exports`, {
    method: "POST",
    body: JSON.stringify({ format: "csv", scope: "table" }),
  })).arrayBuffer());
  const xlsx = Buffer.from(await (await api(admin.cookie, `/tables/${table.id}/exports`, {
    method: "POST",
    body: JSON.stringify({ format: "xlsx", scope: "table" }),
  })).arrayBuffer());
  if (!csv.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) || xlsx[0] !== 0x50 || xlsx[1] !== 0x4b) throw new Error("export proxy verification failed");

  const importForm = new FormData();
  importForm.append("file", new Blob([Buffer.from("名称\r\nProxy imported row\r\n")], { type: "text/csv" }), "proxy-import.csv");
  const preview = await json(admin.cookie, `/tables/${table.id}/imports/preview`, { method: "POST", body: importForm });
  const mapping = { headerRow: 1, encoding: "utf-8", delimiter: "comma", mappings: [{ sourceColumnIndex: 0, targetFieldId: table.primaryFieldId }] };
  const validation = await json(admin.cookie, `/tables/${table.id}/imports/${preview.importSessionId}/validate`, { method: "POST", body: JSON.stringify(mapping) });
  if (!validation.canCommit || validation.validRows !== 1) throw new Error("import validation failed");
  const committed = await json(admin.cookie, `/tables/${table.id}/imports/${preview.importSessionId}/commit`, {
    method: "POST",
    body: JSON.stringify({ ...mapping, validationHash: validation.validationHash }),
  });
  if (committed.createdCount !== 1) throw new Error("import commit failed");

  const viewer = await json(admin.cookie, "/users", {
    method: "POST",
    body: JSON.stringify({ username: `proxy_viewer_test_${suffix}`, displayName: "Proxy Test Viewer", temporaryPassword }),
  }, 201);
  const none = await json(admin.cookie, "/users", {
    method: "POST",
    body: JSON.stringify({ username: `proxy_none_test_${suffix}`, displayName: "Proxy Test No Access", temporaryPassword }),
  }, 201);
  await json(admin.cookie, `/users/${viewer.id}/permissions`, { method: "PUT", body: JSON.stringify({ permissions: [{ tableId: table.id, permission: "view" }] }) });
  await json(admin.cookie, `/users/${none.id}/permissions`, { method: "PUT", body: JSON.stringify({ permissions: [] }) });
  let viewerAuth = await login(`proxy_viewer_test_${suffix}`, temporaryPassword);
  viewerAuth.cookie = await changePassword(viewerAuth.cookie, temporaryPassword, `${userPassword}V`);
  let noneAuth = await login(`proxy_none_test_${suffix}`, temporaryPassword);
  noneAuth.cookie = await changePassword(noneAuth.cookie, temporaryPassword, `${userPassword}N`);
  await api(viewerAuth.cookie, `/attachments/${expected[0].id}/download`);
  await api(noneAuth.cookie, `/attachments/${expected[0].id}/download`, {}, 404);
  await api(viewerAuth.cookie, `/tables/${table.id}/records`, { method: "POST", body: JSON.stringify({ data: { [table.primaryFieldId]: "forbidden" } }) }, 403);

  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, `${JSON.stringify({
    origin,
    tableId: table.id,
    attachmentFieldId: attachmentField.id,
    recordId: record.id,
    attachments: expected,
    uploadDurationMs,
    exportBytes: { csv: csv.length, xlsx: xlsx.length },
    importCreatedCount: committed.createdCount,
    permissions: { viewerDownload: 200, noneDownload: 404, viewerWrite: 403 },
    lifecycle: { remove: true, restore: true, purge: true },
  }, null, 2)}\n`);
  console.log(JSON.stringify({ status: "PASS", fixture: statePath, attachments: expected.length, uploadDurationMs, permissions: "PASS", importExport: "PASS" }, null, 2));
}

async function verifyFixture() {
  const adminUsername = required("PROXY_TEST_ADMIN_USERNAME");
  const adminPassword = required("PROXY_TEST_ADMIN_PASSWORD");
  const state = JSON.parse(await readFile(statePath, "utf8"));
  const admin = await login(adminUsername, adminPassword);
  const record = await json(admin.cookie, `/records/${state.recordId}`);
  const values = record.data[state.attachmentFieldId];
  if (!Array.isArray(values) || values.length !== state.attachments.length) throw new Error("restored attachment metadata mismatch");
  for (const expected of state.attachments) {
    const value = values.find((item) => item.id === expected.id);
    if (!value || value.position !== expected.position || value.size !== expected.size) throw new Error(`restored attachment metadata failed: ${expected.name}`);
    const body = Buffer.from(await (await api(admin.cookie, `/attachments/${expected.id}/download`)).arrayBuffer());
    if (sha256(body) !== expected.sha256) throw new Error(`restored attachment bytes failed: ${expected.name}`);
  }
  console.log(JSON.stringify({ status: "PASS", attachments: state.attachments.length, metadata: "PASS", bytes: "PASS", sha256: "PASS", positions: "PASS", download: "PASS" }, null, 2));
}

if (mode === "create") await createFixture();
else if (mode === "verify") await verifyFixture();
else throw new Error("usage: test-production-proxy.mjs create|verify");
