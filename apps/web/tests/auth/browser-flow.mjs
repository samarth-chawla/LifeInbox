import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

export async function runBrowserAcceptance({ base, storageOrigin, emailMessage, password, runWorker }) {
  const browser = await chromium.launch({ channel: process.env.LIFEINBOX_TEST_BROWSER_CHANNEL || undefined });
  const errors = [];
  const allowedOrigins = new Set([base, storageOrigin]);
  async function registerPage() {
    const context = await browser.newContext({
      baseURL: base, viewport: { width: 390, height: 844 }, acceptDownloads: true,
      extraHTTPHeaders: { "x-lifeinbox-test-ip": "192.0.2.93" },
    });
    await context.route("**/*", (route) => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => errors.push(error.name));
    const email = `browser-${randomUUID()}@example.test`;
    await page.goto("/sign-up");
    await page.getByLabel("Name", { exact: true }).fill("LifeInbox Browser Fixture");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("status").filter({ hasText: "check your inbox" }).waitFor();
    const { code } = await emailMessage(email, "Verify your LifeInbox email");
    assert.ok(code);
    await page.getByRole("link", { name: "Enter verification code" }).click();
    await page.waitForURL("**/verify-email", { waitUntil: "commit" });
    const codeInput = page.getByLabel("Verification code");
    await codeInput.waitFor();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await codeInput.fill(code);
    const [verification] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/email-otp/verify-email"),
      codeInput.press("Enter"),
    ]);
    assert.equal(verification.status(), 200, "Verification code submission");
    await page.waitForURL("**/sign-in", { waitUntil: "commit" });
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("heading", { name: "Your account" }).waitFor();
    return page;
  }

  try {
    const first = await registerPage();
    const second = await registerPage();
    const title = "Pilot fixture field guide";
    await first.getByRole("link", { name: "Open notes" }).click();
    await first.getByLabel("Title", { exact: true }).fill(title);
    await first.getByLabel("Note", { exact: true }).fill("The test field guide is stored in the glovebox.");
    await first.getByRole("button", { name: "Save note" }).click();
    await first.getByRole("heading", { name: title }).waitFor();

    for (const page of [first, second]) {
      await page.goto("/search");
      await page.getByRole("searchbox", { name: "Search terms" }).fill("glovebox");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.getByRole("heading", { name: "Results" }).waitFor();
    }
    const noteLink = first.getByRole("link", { name: title });
    await noteLink.waitFor();
    const notePath = await noteLink.getAttribute("href");
    assert.ok(notePath);
    await second.getByText("No items matched your search.", { exact: true }).waitFor();
    await second.goto(notePath);
    await second.getByRole("heading", { name: "Note unavailable" }).waitFor();

    await first.goto("/files");
    const original = Buffer.from("Synthetic pilot file.");
    await first.locator('input[type="file"]').setInputFiles({
      name: "pilot-sample.txt", mimeType: "text/plain", buffer: original,
    });
    await first.getByRole("button", { name: "Upload file" }).click();
    const fileLink = first.getByRole("link", { name: "Download", exact: true });
    await fileLink.waitFor();
    const [file] = await Promise.all([first.waitForEvent("download"), fileLink.click()]);
    assert.equal(file.suggestedFilename(), "pilot-sample.txt");
    assert.deepEqual(await readFile(await file.path()), original);

    await first.goto("/account");
    await first.getByRole("button", { name: "Export my data" }).click();
    await first.getByText("Export queued.", { exact: true }).waitFor();
    assert.equal(await runWorker("export-worker"), 0);
    const exportLink = first.getByRole("link", { name: "Download export ZIP" });
    await exportLink.waitFor();
    const [archive] = await Promise.all([first.waitForEvent("download"), exportLink.click()]);
    assert.equal(archive.suggestedFilename(), "lifeinbox-export.zip");

    await first.getByText("Request account deletion", { exact: true }).click();
    await first.getByLabel("Current password").fill(password);
    await first.getByLabel("Type DELETE to confirm").fill("DELETE");
    await first.getByRole("button", { name: "Permanently delete account" }).click();
    await first.getByRole("heading", { name: "Account deletion requested" }).waitFor();
    await first.goto("/account");
    await first.getByRole("heading", { name: "Sign in" }).waitFor();
    await second.goto("/account");
    await second.getByRole("heading", { name: "Your account" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
