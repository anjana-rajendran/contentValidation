import fs from "node:fs";
import path from "node:path";

export function generateJsonReport(data, outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(data, null, 2), "utf8");
  console.log(`JSON report generated: ${outputPath}`);
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export function generateHtmlReport(data, outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const { summary, results = [] } = data;
  const rows = results.map((item) => `
    <tr class="${escapeHtml(item.status)}">
      <td>${escapeHtml(item.type)}</td>
      <td>${escapeHtml(item.status)}</td>
      <td>${escapeHtml(item.expected)}</td>
      <td>${escapeHtml(item.actual)}</td>
    </tr>`).join("");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Content Validation - ${escapeHtml(summary.page)}</title>
<style>
body{font:14px/1.5 Arial,sans-serif;margin:28px;color:#222}h1{margin-bottom:4px}
.meta{overflow-wrap:anywhere;color:#555}.summary{display:flex;gap:18px;flex-wrap:wrap;margin:20px 0}
.metric{padding:12px 16px;border:1px solid #ddd;border-radius:6px;min-width:90px}
table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #ddd;padding:9px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#f3f3f3}.PASS td:nth-child(2){color:#16743a}.FAIL td:nth-child(2),.MISSING td:nth-child(2){color:#b42318}
</style></head><body>
<h1>Content Validation Report</h1><h2>${escapeHtml(summary.page)}</h2>
<p class="meta">Reference: ${escapeHtml(summary.referenceUrl)}<br>Candidate: ${escapeHtml(summary.candidateUrl)}</p>
<div class="summary">
<div class="metric">Total<br><strong>${summary.total}</strong></div>
<div class="metric">Passed<br><strong>${summary.passed}</strong></div>
<div class="metric">Failed<br><strong>${summary.failed}</strong></div>
<div class="metric">Missing<br><strong>${summary.missing}</strong></div>
<div class="metric">Extra<br><strong>${summary.extra}</strong></div>
<div class="metric">Match<br><strong>${summary.percentage}%</strong></div>
</div>
<table><thead><tr><th>Type</th><th>Status</th><th>Reference (Expected)</th><th>Candidate (Actual)</th></tr></thead>
<tbody>${rows}</tbody></table>
${data.diagnostics ? `
<h2>Extraction diagnostics</h2>
<p>Each text entry lists its DOM selector and tag. Use this to trace repeated source elements.</p>
<h3>Reference text blocks</h3>
<table><thead><tr><th>Text</th><th>Tag</th><th>DOM selector</th></tr></thead><tbody>
${(data.diagnostics.referenceTextBlocks || []).map((item) => `<tr><td>${escapeHtml(item.text)}</td><td>${escapeHtml(item.tagName)}</td><td>${escapeHtml(item.selector)}</td></tr>`).join("")}
</tbody></table>
<h3>Candidate text blocks</h3>
<table><thead><tr><th>Text</th><th>Tag</th><th>DOM selector</th></tr></thead><tbody>
${(data.diagnostics.candidateTextBlocks || []).map((item) => `<tr><td>${escapeHtml(item.text)}</td><td>${escapeHtml(item.tagName)}</td><td>${escapeHtml(item.selector)}</td></tr>`).join("")}
</tbody></table>` : ""}
</body></html>`;

  fs.writeFileSync(outputPath, html, "utf8");
  console.log(`HTML report generated: ${outputPath}`);
}
