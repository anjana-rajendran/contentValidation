import { chromium } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { loadEnv } from "./utils/load-env.js";

loadEnv();

const {
  AEM_USERNAME,
  AEM_PASSWORD,
  AEM_LOGIN_URL = "http://localhost:4502"
} = process.env;

if (!AEM_USERNAME || !AEM_PASSWORD) {
  throw new Error("Set AEM_USERNAME and AEM_PASSWORD in your local .env file.");
}

const authDirectory = path.resolve("playwright/.auth");
const authFile = path.join(authDirectory, "aem-storage-state.json");
fs.mkdirSync(authDirectory, { recursive: true });

const browser = await chromium.launch({ headless: false });
const context = await browser.newContext();
const page = await context.newPage();

try {
  await page.goto(AEM_LOGIN_URL, { waitUntil: "domcontentloaded" });

  // Standard AEM Granite login selectors; adjust only if your login form differs.
  const username = page.locator('input[name="j_username"], input[name="username"]').first();
  const password = page.locator('input[name="j_password"], input[type="password"]').first();

  await username.waitFor({ state: "visible", timeout: 15000 });
  await username.fill(AEM_USERNAME);
  await password.fill(AEM_PASSWORD);

  const submit = page.locator(
    'button[type="submit"], input[type="submit"], button:has-text("Sign In"), button:has-text("Log In")'
  ).first();
  await submit.click();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);

  const stillOnLogin = await password.isVisible().catch(() => false);
  if (stillOnLogin) {
    throw new Error("AEM still shows the login form. Check credentials and login selectors.");
  }

  console.log("Confirm that AEM authoring is accessible in the opened browser.");
  await page.pause();

  await context.storageState({ path: authFile });
  console.log(`AEM authentication state saved to: ${authFile}`);
} finally {
  await browser.close();
}
