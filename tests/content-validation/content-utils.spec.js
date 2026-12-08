import { test, expect } from "@playwright/test";
import {
  extractPageContent,
  compareText,
  compareLinks,
  compareAssets,
  compareButtons,
  compareVideos
} from "../../utils/content-validation/content-utils.js";

const urlOptions = {
  pairedOrigins: ["https://public.example.test", "http://preview.example.test"],
  ignoreQueryParams: ["preview"],
  stripExtensions: [".html"],
  candidate: {
    pathMappings: [{ from: "/content/site/en", to: "" }]
  }
};

test.describe("Generic content extraction", () => {
  test("extracts visible text, controls and media while respecting configured exclusions", async ({ page }) => {
    await page.setContent(`
      <base href="https://public.example.test/">
      <header><h1>Excluded header</h1></header>
      <main>
        <h1>Page title</h1>
        <div><span>Card</span><span> description</span></div>
        <p>Visible paragraph.</p>
        <p aria-hidden="true">Visible accessibility-hidden copy</p>
        <p style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Visually clipped copy</p>
        <a href="/article">Read article</a>
        <button type="button">Open details</button>
        <img src="https://cdn.example.test/images/item.png" alt="Item">
        <video><source src="https://cdn.example.test/media/clip.mp4" type="video/mp4"></video>
        <iframe src="https://player.example.test/embed/123"></iframe>
      </main>
      <footer><p>Excluded footer</p></footer>
    `);

    const extracted = await extractPageContent(page, {
      excludeSelectors: ["header", "footer"],
      videoIframePatterns: ["player\\.example\\.test/embed"]
    });

    expect(extracted.text).toContain("Page title");
    expect(extracted.text).toContain("Card description");
    expect(extracted.text).toContain("Visible paragraph.");
    expect(extracted.text).not.toContain("Excluded header");
    expect(extracted.text).not.toContain("Excluded footer");
    expect(extracted.text).toContain("Visible accessibility-hidden copy");
    expect(extracted.text).not.toContain("Visually clipped copy");
    expect(extracted.links[0].label).toBe("Read article");
    expect(extracted.buttons[0].label).toBe("Open details");
    expect(extracted.images.some((item) => item.src.endsWith("/item.png"))).toBeTruthy();
    expect(extracted.videos.some((item) => item.src.endsWith("/clip.mp4"))).toBeTruthy();
    expect(extracted.videos.some((item) => item.src.includes("/embed/123"))).toBeTruthy();
    expect(extracted.textDetails[0]).toHaveProperty("selector");
  });

  test("preserves inline link reading order and spaces", async ({ page }) => {
    await page.setContent(`
      <main>
        <p>Sign in to <a href="/account">your account</a> before continuing.</p>
        <p><span>Readers</span> <span>discover</span> <span>books.</span></p>
      </main>
    `);
    const extracted = await extractPageContent(page);
    expect(extracted.text).toContain("Sign in to your account before continuing.");
    expect(extracted.text).toContain("Readers discover books.");
  });

  test("does not combine text from multiple semantic descendants of a stretched link", async ({ page }) => {
    await page.setContent(`
      <main>
        <a href="/guide">
          CATEGORY
          <h2>Guide title</h2>
          <p>Description copy.</p>
          <span>Read more</span>
        </a>
      </main>
    `);
    const extracted = await extractPageContent(page);
    expect(extracted.text).toEqual(["CATEGORY", "Guide title", "Description copy.", "Read more"]);
  });

  test("uses a card heading as the link label when no explicit accessible name exists", async ({ page }) => {
    await page.setContent(`
      <main>
        <a href="/guide">
          <span>CATEGORY</span>
          <h2>Guide title</h2>
          <p>Description copy.</p>
          <span>Read more</span>
        </a>
      </main>
    `);
    const extracted = await extractPageContent(page);
    expect(extracted.links[0].label).toBe("Guide title");
  });

  test("uses rendered line breaks in headings", async ({ page }) => {
    await page.setContent("<main><h2>Frequently asked<br>questions, answered</h2></main>");
    const extracted = await extractPageContent(page);
    expect(extracted.text).toContain("Frequently asked questions, answered");
  });

  test("uses rendered visibility instead of ARIA and inert state", async ({ page }) => {
    await page.setContent(`
      <main>
        <div hidden><p>Hidden one</p></div>
        <div inert><p>Visible inert content</p></div>
        <div aria-hidden="true"><p>Visible aria-hidden content</p></div>
        <div style="display:none"><p>Visually hidden content</p></div>
        <p>Visible copy</p>
      </main>
    `);
    const extracted = await extractPageContent(page);
    expect(extracted.text).toEqual([
      "Visible inert content",
      "Visible aria-hidden content",
      "Visible copy"
    ]);
  });
});

test.describe("Generic text comparison", () => {
  test("passes exact text split across adjacent blocks", () => {
    const result = compareText(["First sentence. Second sentence."], ["First sentence.", "Second sentence."]);
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe("PASS");
  });

  test("fails on wording, capitalization and punctuation changes", () => {
    expect(compareText(["A reader discovers a book."], ["A reader finds a book."])[0].status).toBe("FAIL");
    expect(compareText(["Page title"], ["page title"])[0].status).toBe("FAIL");
    expect(compareText(["Page title."], ["Page title"])[0].status).toBe("FAIL");
    expect(compareText(["Book copy."], ["Book copy.."])[0].status).toBe("FAIL");
  });

  test("reserves a case-only heading mismatch before matching longer phrases", () => {
    const result = compareText(
      ["Out-of-home ads", "Ready to get started with out-of-home ads?"],
      ["Out-of-home Ads"]
    );

    expect(result[0]).toMatchObject({
      status: "FAIL",
      expected: "Out-of-home ads",
      actual: "Out-of-home Ads"
    });
    expect(result[1]).toMatchObject({
      status: "MISSING",
      expected: "Ready to get started with out-of-home ads?",
      actual: ""
    });
  });

  test("preserves duplicate occurrences when complete blocks differ only by case", () => {
    const result = compareText(
      ["Repeated heading", "Repeated heading"],
      ["Repeated Heading", "Repeated Heading"]
    );

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.status)).toEqual(["FAIL", "FAIL"]);
    expect(result.map((item) => item.actual)).toEqual([
      "Repeated Heading",
      "Repeated Heading"
    ]);
  });

  test("does not classify punctuation changes as case-only matches", () => {
    const result = compareText(["Heading."], ["Heading"]);
    expect(result[0].status).toBe("FAIL");
  });

  test("reports unrelated text as missing", () => {
    expect(compareText(["Expected page copy"], ["Different unrelated wording"])[0].status).toBe("MISSING");
  });

  test("reports shortened sentences as a failure with the actual copy", () => {
    const result = compareText(
      ["A complete sentence contains more information for the reader."],
      ["A complete sentence contains more information"]
    );
    expect(result[0].status).toBe("FAIL");
    expect(result[0].actual).toBe("A complete sentence contains more information");
  });

  test("matches a standalone phrase before the same phrase inside a longer block", () => {
    const result = compareText(["Products"], ["New Products guide", "Products"]);
    expect(result[0].status).toBe("PASS");
    expect(result[0].actual).toBe("Products");
  });
});

test.describe("Generic URL and media comparison", () => {
  test("maps configured preview paths to public routes", () => {
    const result = compareLinks(
      [{label:"Article",href:"https://public.example.test/articles/one"}],
      [{label:"Article",href:"http://preview.example.test/content/site/en/articles/one.html?preview=true"}],
      urlOptions
    );
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe("PASS");
  });

  test("fails when link labels differ despite matching destination", () => {
    const result = compareLinks(
      [{label:"Read article",href:"https://public.example.test/articles/one"}],
      [{label:"Open article",href:"http://preview.example.test/content/site/en/articles/one.html"}],
      urlOptions
    );
    expect(result).toHaveLength(1);
    expect(result[0].status).toBe("FAIL");
  });

  test("does not map an unrelated hostname to the paired site", () => {
    const result = compareLinks(
      [{label:"Article",href:"https://public.example.test/articles/one"}],
      [{label:"Article",href:"http://unrelated.example.test/content/site/en/articles/one"}],
      urlOptions
    );
    expect(result[0].status).toBe("FAIL");
  });

  test("compares resource URLs with explicit side-specific identity rules", () => {
    const result = compareAssets(
      [{src:"https://cdn.example.test/rendered/item-1"}],
      [{src:"http://preview.example.test/media/item-1.png"}],
      {
        pairedOrigins: ["https://cdn.example.test", "http://preview.example.test"],
        expected: {identityPatterns:[{pattern:"^/rendered/([^/]+)$",replacement:"/$1"}]},
        candidate: {identityPatterns:[{pattern:"^/media/([^/]+)\\.png$",replacement:"/$1"}]}
      }
    );
    expect(result[0].status).toBe("PASS");
  });

  test("compares button labels and configured target routes", () => {
    const result = compareButtons(
      [{label:"Register",href:"https://public.example.test/register"}],
      [{label:"Register",href:"http://preview.example.test/content/site/en/register.html"}],
      urlOptions
    );
    expect(result[0].status).toBe("PASS");
  });

  test("compares native video sources", () => {
    const result = compareVideos(
      [{src:"https://cdn.example.test/media/clip.mp4"}],
      [{src:"http://preview.example.test/media/clip.mp4"}],
      { pairedOrigins: ["https://cdn.example.test", "http://preview.example.test"] }
    );
    expect(result[0].status).toBe("PASS");
  });
});
