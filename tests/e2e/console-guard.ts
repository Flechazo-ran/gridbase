import { expect, type Page } from "@playwright/test";

const EXPECTED_AUTH_NETWORK_NOISE =
  /^Failed to load resource: the server responded with a status of (400|401) \(/;

export function guardBrowserConsole(page: Page): () => void {
  const consoleIssues: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (!["warning", "error"].includes(message.type())) return;
    const text = message.text();
    if (!EXPECTED_AUTH_NETWORK_NOISE.test(text)) consoleIssues.push(text);
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  return () => {
    expect(consoleIssues).toEqual([]);
    expect(pageErrors).toEqual([]);
  };
}
