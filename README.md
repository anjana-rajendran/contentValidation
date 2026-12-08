This POC demonstrates **Playwright UI automation with a dynamic QA dashboard**.

### Flow

```text
Playwright Tests
      ↓
GitHub Actions
      ↓
Test Results + HTML Report
      ↓
Dynamic QA Dashboard
      ↓
GitHub Pages...........
```

### What it includes

* Playwright UI automation
* Page Object Model (POM)
* Helpers and JSON test data
* GitHub Actions CI execution
* Dynamic test module/status reporting
* Centralized Playwright HTML report
* GitHub Pages dashboard

### Dashboard

The dashboard automatically displays the modules and test results from the Playwright execution.

**QA Dashboard:**
https://anjana0894-qa.github.io/qa-reports-dashboard/


## AEM Content Validation

This module compares visible page content between a production page and its authored AEM equivalent. It is deliberately data-driven: add one object per page in `testData/content-pages.json`.

### Coverage

- All visible text content, including H1-H6 heading text (heading tag levels are not compared)
- Links and CTA labels with their destination URLs
- Image URLs, including CSS background images and video poster images
- Button labels and destination URLs where present
- Video source URLs and embedded video URLs
- Download links
- Full-page screenshots of production and AEM pages
- JSON and standalone HTML comparison reports

The AEM author instance must be running locally and reachable from the machine executing Playwright. This suite is a local validation workflow; it is not run by the hosted GitHub Actions workflow because that runner cannot access your local AEM instance.

### Setup

1. Pull the branch `fix/content-validation-dom-matching` after reviewing/merging its PR.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `.env`.
4. Fill in your local AEM credentials in `.env`:

```env
AEM_LOGIN_URL=http://localhost:4502
AEM_USERNAME=your_aem_username
AEM_PASSWORD=your_aem_password
```

5. Generate the authenticated browser storage state:

```bash
node setup-auth.js
```

A visible browser opens and signs in to AEM. Verify that the author environment is accessible, then resume the Playwright Inspector when prompted. The session is saved under `playwright/.auth/`, which is ignored by Git.

### Run content validation

Run the actual Production vs AEM page comparison:

```bash
npm run test:content
```

This runs only `tests/content-validation/content-validation.spec.js` against the pages configured in `testData/content-pages.json`. It requires the local AEM author to be running and the authentication state to exist. Reports and screenshots are written under the ignored local `reports/` directory. The test fails when it finds content differences. AEM authentication is checked before extraction so a login page is not mistaken for page content.

The utility unit tests are not required for routine page validation. Run them only when changing or debugging the extraction/comparison logic:

```bash
npm run test:content:utils
```

### Add another page

Add another object to `testData/content-pages.json`:

```json
{
  "name": "Another Page",
  "productionUrl": "https://www.example.com/page",
  "aemUrl": "http://localhost:4502/content/site/page.html?wcmmode=disabled",
  "aemContentRoot": "/content/site",
  "aemRoutePrefix": "/solutions/industries",
  "excludeSelectors": ["header", "footer"]
}
```

Use the actual content root for each AEM site. Set `aemRoutePrefix` when the path remaining after removing the AEM content root needs to be prefixed to match the production route. For the Book Ads example, `/book-ads` becomes `/solutions/industries/book-ads`. Only compare the specific production and AEM page equivalents in the configuration.
