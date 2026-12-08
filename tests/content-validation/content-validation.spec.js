import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import {
  extractPageContent,
  compareText,
  compareLinks,
  compareAssets,
  compareButtons,
  compareVideos,
  compareDownloads
} from "../../utils/content-validation/content-utils.js";
import { generateJsonReport, generateHtmlReport } from "../../utils/content-validation/report-utils.js";

const pageConfigs = JSON.parse(fs.readFileSync(path.resolve("testData/content-pages.json"), "utf8"));

if (!Array.isArray(pageConfigs)) {
  throw new Error("testData/content-pages.json must contain an array of page configurations.");
}

for (const [index, config] of pageConfigs.entries()) {
  if (!config || typeof config.name !== "string" ||
      typeof config.reference?.url !== "string" ||
      typeof config.candidate?.url !== "string") {
    throw new Error(
      "Invalid page configuration at index " + index +
      ": name, reference.url, and candidate.url are required."
    );
  }
}

async function loadLazyContent(page, options = {}) {
  const maxScrolls = options.maxScrolls ?? 80;
  const scrollFraction = options.scrollFraction ?? 0.8;
  const minimumScroll = options.minimumScroll ?? 300;
  const waitAfterScroll = options.waitAfterScrollMs ?? 180;
  const stableBottomChecks = options.stableBottomChecks ?? 3;

  let stableAtBottom = 0;
  for (let step = 0; step < maxScrolls; step++) {
    const before = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
      scrollY: window.scrollY
    }));

    await page.evaluate((settings) => {
      window.scrollBy(0, Math.max(settings.minimumScroll, Math.floor(window.innerHeight * settings.scrollFraction)));
    }, { minimumScroll, scrollFraction });
    await page.waitForTimeout(waitAfterScroll);

    const after = await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      viewport: window.innerHeight,
      scrollY: window.scrollY
    }));

    const atBottom = after.scrollY + after.viewport >= after.height - 4;
    stableAtBottom = atBottom && after.height === before.height ? stableAtBottom + 1 : 0;
    if (stableAtBottom >= stableBottomChecks) break;
  }

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(options.finalWaitMs ?? 350);
  // Fonts and image decoding can remain pending indefinitely on pages with
  // slow, broken, or externally hosted assets. Bound this optional readiness
  // wait so it cannot consume the entire Playwright test timeout.
  const assetReadyTimeoutMs = options.assetReadyTimeoutMs ?? 5000;
  await page.evaluate(async (timeoutMs) => {
    const readinessTasks = [];

    if (document.fonts && document.fonts.ready) {
      readinessTasks.push(document.fonts.ready);
    }

    for (const image of document.images) {
      if (typeof image.decode === "function") {
        readinessTasks.push(image.decode());
      }
    }

    await Promise.race([
      Promise.allSettled(readinessTasks),
      new Promise((resolve) => window.setTimeout(resolve, timeoutMs))
    ]);
  }, assetReadyTimeoutMs);
}

async function createContext(browser, contextOptions = {}, authentication = {}) {
  const options = { ...contextOptions };
  if (authentication.storageState) {
    const storageState = path.resolve(authentication.storageState);
    expect(fs.existsSync(storageState), "Configured storage state not found: " + storageState).toBeTruthy();
    options.storageState = storageState;
  }
  return browser.newContext(options);
}

async function hasAuthenticationPrompt(page, authentication = {}) {
  for (const pattern of authentication.loginUrlPatterns || []) {
    if (new RegExp(pattern, "i").test(page.url())) return true;
  }
  for (const selector of authentication.loginSelectors || []) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return true;
  }
  return false;
}

test.describe("Configured content validation", () => {
  for (const pageConfig of pageConfigs) {
    test("Content validation - " + pageConfig.name, async ({ browser }) => {
      test.setTimeout(pageConfig.timeouts && pageConfig.timeouts.test || 120000);

      const referenceContext = await createContext(
        browser,
        pageConfig.reference.context || {},
        pageConfig.reference.authentication || {}
      );
      const candidateContext = await createContext(
        browser,
        pageConfig.candidate.context || {},
        pageConfig.candidate.authentication || {}
      );

      try {
        const referencePage = await referenceContext.newPage();
        const candidatePage = await candidateContext.newPage();
        const navigationTimeout = pageConfig.timeouts && pageConfig.timeouts.navigation || 60000;
        const waitUntil = pageConfig.navigation && pageConfig.navigation.waitUntil || "domcontentloaded";

        await Promise.all([
          referencePage.goto(pageConfig.reference.url, { waitUntil, timeout: navigationTimeout }),
          candidatePage.goto(pageConfig.candidate.url, { waitUntil, timeout: navigationTimeout })
        ]);

        const networkIdleTimeout = pageConfig.timeouts && pageConfig.timeouts.networkIdle || 20000;
        await Promise.all([
          referencePage.waitForLoadState("networkidle", { timeout: networkIdleTimeout }).catch(() => {}),
          candidatePage.waitForLoadState("networkidle", { timeout: networkIdleTimeout }).catch(() => {})
        ]);

        const [referenceAuthPrompt, candidateAuthPrompt] = await Promise.all([
          hasAuthenticationPrompt(referencePage, pageConfig.reference.authentication),
          hasAuthenticationPrompt(candidatePage, pageConfig.candidate.authentication)
        ]);
        expect(referenceAuthPrompt, "Authentication prompt detected at: " + referencePage.url()).toBeFalsy();
        expect(candidateAuthPrompt, "Authentication prompt detected at: " + candidatePage.url()).toBeFalsy();

        await Promise.all([
          loadLazyContent(referencePage, pageConfig.lazyLoad || {}),
          loadLazyContent(candidatePage, pageConfig.lazyLoad || {})
        ]);

        const screenshotDir = path.resolve(
          "reports/screenshots",
          pageConfig.name.replace(/[^a-z0-9]+/gi, "-")
        );
        fs.mkdirSync(screenshotDir, { recursive: true });
        const referenceScreenshot = path.join(screenshotDir, "reference.png");
        const candidateScreenshot = path.join(screenshotDir, "candidate.png");
        await Promise.all([
          referencePage.screenshot({ path: referenceScreenshot, fullPage: true }),
          candidatePage.screenshot({ path: candidateScreenshot, fullPage: true })
        ]);

        const extractionOptions = pageConfig.extraction || {};
        const [reference, candidate] = await Promise.all([
          extractPageContent(referencePage, extractionOptions),
          extractPageContent(candidatePage, extractionOptions)
        ]);

        const pairedOrigins = [
          new URL(pageConfig.reference.url).origin,
          new URL(pageConfig.candidate.url).origin,
          ...((pageConfig.urlComparison && pageConfig.urlComparison.pairedOrigins) || [])
        ];
        const urlOptions = { ...(pageConfig.urlComparison || {}), pairedOrigins };
        const assetOptions = {
          ...(pageConfig.assetComparison || {}),
          pairedOrigins: [
            ...pairedOrigins,
            ...((pageConfig.assetComparison && pageConfig.assetComparison.pairedOrigins) || [])
          ]
        };
        const videoOptions = {
          ...(pageConfig.videoComparison || {}),
          pairedOrigins: [
            ...pairedOrigins,
            ...((pageConfig.videoComparison && pageConfig.videoComparison.pairedOrigins) || [])
          ]
        };

        const results = [
          ...compareText(
            reference.text,
            candidate.text,
            pageConfig.textComparison && pageConfig.textComparison.threshold,
            pageConfig.textComparison && pageConfig.textComparison.maxMergeBlocks
          ),
          ...compareLinks(reference.links, candidate.links, urlOptions),
          ...compareAssets(reference.assets, candidate.assets, assetOptions),
          ...compareButtons(reference.buttons, candidate.buttons, urlOptions),
          ...compareVideos(reference.videos, candidate.videos, videoOptions),
          ...compareDownloads(reference.downloads, candidate.downloads, urlOptions)
        ];

        const count = (status) => results.filter((item) => item.status === status).length;
        const summary = {
          page: pageConfig.name,
          referenceUrl: pageConfig.reference.url,
          candidateUrl: pageConfig.candidate.url,
          total: results.length,
          passed: count("PASS"),
          failed: count("FAIL"),
          missing: count("MISSING"),
          extra: count("EXTRA")
        };
        summary.percentage = summary.total ? Number((summary.passed / summary.total * 100).toFixed(2)) : 0;

        const reportData = {
          summary,
          results,
          pageMetadata: {
            referenceTitle: reference.pageTitle,
            candidateTitle: candidate.pageTitle,
            finalReferenceUrl: reference.pageUrl,
            finalCandidateUrl: candidate.pageUrl
          },
          screenshots: {
            reference: path.relative(process.cwd(), referenceScreenshot),
            candidate: path.relative(process.cwd(), candidateScreenshot)
          },
          diagnostics: {
            referenceTextBlocks: reference.textDetails,
            candidateTextBlocks: candidate.textDetails
          }
        };

        const reportDir = path.resolve("reports");
        const reportName = pageConfig.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
        generateJsonReport(reportData, path.join(reportDir, reportName + "-report.json"));
        generateHtmlReport(reportData, path.join(reportDir, reportName + "-report.html"));

        console.log("Content validation summary:", summary);
        expect(
          results.filter((item) => item.status !== "PASS"),
          "Content differences found. See reports/" + reportName + "-report.html"
        ).toHaveLength(0);
      } finally {
        await referenceContext.close();
        await candidateContext.close();
      }
    });
  }
});
