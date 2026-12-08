function normalizeText(value = "") {
  return String(value).replace(/\s+/g, " ").trim();
}

export async function extractPageContent(page, extractionOptions = {}) {
  const options = Array.isArray(extractionOptions)
    ? { excludeSelectors: extractionOptions }
    : (extractionOptions || {});
  return page.evaluate((config) => {
    // The extraction engine has no site-specific content exclusions.
    // Site regions and component exclusions are configured by the caller.
    const excludedSelectors = [
      "script",
      "style",
      "noscript",
      "template",
      ...(config.excludeSelectors || [])
    ];

    // Prefer semantic content blocks over interactive descendants. This keeps
    // inline anchor labels inside their original paragraph/heading in reading
    // order, while links and buttons are still collected separately below.
    const textBlockSelectors = (
      config.textBlockSelectors || [
        "h1", "h2", "h3", "h4", "h5", "h6",
        "p", "li", "blockquote", "figcaption", "label",
        "td", "th", "dt", "dd", "summary"
      ]
    ).join(",");
    const interactiveTextSelectors = (
      config.interactiveTextSelectors || [
        "a", "button", "[role='button']", "[role='link']"
      ]
    ).join(",");

    const isExcluded = (element) => {
      if (!element) return false;
      return excludedSelectors.some((selector) => {
        try {
          return element.matches(selector) || Boolean(element.closest(selector));
        } catch {
          return false;
        }
      });
    };

    const isVisible = (element) => {
      if (!element || isExcluded(element)) return false;

      // Check the complete ancestor chain; child styles alone do not reveal
      // content hidden by a non-rendered or transparent parent. ARIA and inert
      // states are not assumed to be visually hidden.
      for (let current = element; current && current.nodeType === Node.ELEMENT_NODE; current = current.parentElement) {
        if (current.hasAttribute("hidden")) return false;

        const style = window.getComputedStyle(current);
        if (style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse" ||
            style.contentVisibility === "hidden" ||
            Number(style.opacity) === 0) return false;
      }

      const rect = element.getBoundingClientRect();
      const elementStyle = window.getComputedStyle(element);
      if ((rect.width <= 0 || rect.height <= 0) && elementStyle.display !== "contents") return false;

      // Recognize clipped one-pixel accessibility text without relying on CSS classes.
      const style = window.getComputedStyle(element);
      const clipped = style.clip !== "auto" ||
        (style.clipPath && style.clipPath !== "none");
      if (clipped && rect.width <= 2 && rect.height <= 2) return false;

      return true;
    };

    // Collect every visible text node, grouping related inline fragments by
    // their nearest semantic text block. Heading tag levels are not recorded.
    const textGroups = new Map();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;

    while ((node = walker.nextNode())) {
      const rawValue = node.nodeValue || "";
      const parent = node.parentElement;
      if (!parent || isExcluded(parent) || !isVisible(parent)) continue;
      if (parent.closest("input, textarea, select, option, script, style, noscript")) continue;

      const semanticBlock = parent.closest(textBlockSelectors);
      const interactiveBlock = parent.closest(interactiveTextSelectors);
      const interactiveHasSemanticChildren = Boolean(
        interactiveBlock && interactiveBlock.querySelector(textBlockSelectors)
      );

      // Preserve whitespace-only text nodes between inline children, but do
      // not turn indentation outside semantic/interactive blocks into content.
      if (!rawValue.trim() && !semanticBlock && !interactiveBlock) continue;

      // Paragraphs/headings keep inline link text in reading order. For a
      // stretched card link containing several semantic blocks, do not group
      // all remaining text into the outer anchor: that would compare the
      // card's eyebrow and CTA as one component-specific text string. Keep
      // standalone links as one text unit when they contain no semantic blocks.
      const inlineTextBlock = interactiveHasSemanticChildren
        ? parent.closest("span, strong, em, b, i") || parent
        : null;
      let blockContainer = parent;
      if (!semanticBlock && !interactiveBlock) {
        for (let current = parent; current && current !== document.body; current = current.parentElement) {
          const display = window.getComputedStyle(current).display;
          if (display && display !== "inline" && display !== "contents") {
            blockContainer = current;
            break;
          }
        }
      }
      const groupElement = semanticBlock ||
        inlineTextBlock ||
        interactiveBlock ||
        blockContainer;
      if (!isVisible(groupElement)) continue;

      const fragments = textGroups.get(groupElement) || [];
      fragments.push(rawValue);
      textGroups.set(groupElement, fragments);
    }

    // Concatenate raw text nodes before whitespace normalization. Joining
    // trimmed fragments with spaces corrupts punctuation such as "visit."
    // and apostrophes such as "it's" when those characters occupy own nodes.
    const describeElement = (element) => {
      const parts = [];
      let current = element;
      while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body) {
        const tag = current.tagName.toLowerCase();
        const siblings = current.parentElement
          ? [...current.parentElement.children].filter((child) => child.tagName === current.tagName)
          : [];
        parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(current) + 1})`);
        current = current.parentElement;
      }
      return ["body", ...parts].join(" > ");
    };

    const textDetails = [...textGroups.entries()]
      .map(([groupElement, fragments]) => {
        // innerText reflects rendered line breaks (for example, an h2 with
        // an explicit <br>). Collapsing that whitespace prevents words on
        // separate visual lines from being joined together accidentally.
        // A stretched card anchor may contain multiple semantic descendants.
        // For text nodes that belong directly to that anchor, innerText would
        // re-read every nested heading/paragraph and create a duplicate combined
        // block. Use only the direct text-node fragments for that anchor.
        const hasNestedSemanticBlocks = Boolean(groupElement.querySelector(textBlockSelectors));
        const renderedText = hasNestedSemanticBlocks ? "" : (groupElement.innerText || "");
        const fallbackText = fragments.join("");
        const value = (renderedText || fallbackText).replace(/\s+/g, " ").trim();
        if (!value) return null;
        return {
          text: value,
          selector: describeElement(groupElement),
          tagName: groupElement.tagName.toLowerCase()
        };
      })
      .filter(Boolean);
    const text = textDetails.map((item) => item.text);

    const cleanLabel = (value = "") => {
      // Some authoring paths store HTML-escaped markup in aria-label. Decode
      // entities, remove any residual tags, and compare the actual label text.
      const decoder = document.createElement("textarea");
      decoder.innerHTML = String(value);
      return decoder.value
        .replace(/<\/?[a-z][^>]*>/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    };

    const getLabel = (element) => {
      const labelledBy = (element.getAttribute("aria-labelledby") || "")
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText || "")
        .filter(Boolean)
        .join(" ");
      const accessibleLabel = cleanLabel(element.getAttribute("aria-label") || labelledBy);
      const visibleLabel = cleanLabel(element.innerText || "");
      const titleLabel = cleanLabel(element.getAttribute("title") || "");
      const inputLabel = cleanLabel(
        element.labels ? [...element.labels].map((label) => label.innerText).join(" ") : ""
      ) || cleanLabel(element.value || "");
      const headingLabel = cleanLabel(
        element.querySelector("h1, h2, h3, h4, h5, h6")?.innerText || ""
      );
      const imageLabel = cleanLabel(
        [...element.querySelectorAll("img[alt]")]
          .map((image) => image.getAttribute("alt"))
          .filter(Boolean)
          .join(" ")
      );
      return accessibleLabel || headingLabel || visibleLabel || titleLabel || inputLabel || imageLabel;
    };

    // Every anchor link is recorded with its visible/accessibility label and
    // destination URL. CTA anchors styled as buttons are included here too.
    const links = [...document.querySelectorAll("a[href], [role='link'][href]")]
      .filter((element) => isVisible(element))
      .map((element) => ({
        label: getLabel(element),
        text: getLabel(element),
        href: element.href || element.getAttribute("href") || ""
      }))
      .filter((item) => item.href);

    // Native buttons and role=button controls are checked by label. A control
    // that exposes a destination/form action includes that URL as well.
    const buttons = [...document.querySelectorAll(
      "button, [role='button'], input[type='button'], input[type='submit'], input[type='reset']"
    )]
      .filter((element) => isVisible(element))
      .map((element) => ({
        label: getLabel(element),
        text: getLabel(element),
        href: element.href ||
          element.getAttribute("href") ||
          element.formAction ||
          element.getAttribute("formaction") ||
          ""
      }))
      .filter((item) => item.label || item.href);

    // Use the browser-selected image URL (currentSrc) so srcset/picture
    // renditions are represented. Keep the full URL in the report.
    const images = [...document.querySelectorAll("img")]
      .filter((element) => isVisible(element))
      .map((element) => ({
        src: element.currentSrc ||
          element.src ||
          element.getAttribute("data-src") ||
          element.getAttribute("data-lazy-src") ||
          "",
        alt: (element.getAttribute("alt") || "").trim()
      }))
      .filter((item) => item.src);

    // Include CSS background-image URLs because components may render
    // hero/card imagery as backgrounds rather than <img> elements.
    const backgroundImages = [];
    for (const element of document.querySelectorAll("body *")) {
      if (!isVisible(element)) continue;
      const backgroundImage = window.getComputedStyle(element).backgroundImage;
      if (!backgroundImage || backgroundImage === "none") continue;

      const matches = backgroundImage.matchAll(/url\((['"]?)(.*?)\1\)/g);
      for (const match of matches) {
        const src = match[2];
        if (!src || src.startsWith("data:") || src.startsWith("blob:")) continue;
        backgroundImages.push({
          src: new URL(src, location.href).href,
          alt: (element.getAttribute("aria-label") || element.getAttribute("title") || "").trim(),
          source: "background"
        });
      }
    }

    const videoPosters = [...document.querySelectorAll("video[poster]")]
      .filter((element) => isVisible(element))
      .map((element) => ({
        src: element.poster,
        alt: "",
        source: "video-poster"
      }))
      .filter((item) => item.src);

    const allImages = [
      ...images.map((item) => ({ ...item, source: "img" })),
      ...backgroundImages,
      ...videoPosters
    ];

    const configuredVideoFramePatterns = (config.videoIframePatterns || [])
      .map((pattern) => new RegExp(pattern, "i"));
    const videoFileExtensions = new Set(
      (config.videoFileExtensions || ["mp4", "m4v", "mov", "webm", "ogv", "ogg", "m3u8"])
        .map((extension) => extension.toLowerCase().replace(/^\./, ""))
    );
    const isVideoEmbed = (value, element) => {
      let pathname = "";
      try { pathname = new URL(value, location.href).pathname.toLowerCase(); }
      catch { pathname = String(value).toLowerCase().split(/[?#]/)[0]; }
      const isVideoFile = [...videoFileExtensions].some((extension) =>
        pathname.endsWith("." + extension)
      );
      const semanticLabel = [
        element?.getAttribute("title"),
        element?.getAttribute("aria-label"),
        element?.getAttribute("name")
      ].filter(Boolean).join(" ");
      const genericEmbedPath = /\/(?:embed|video|player)(?:\/|$)/i.test(pathname);
      const genericVideoLabel = /\b(video|player)\b/i.test(semanticLabel);
      return isVideoFile || genericEmbedPath || genericVideoLabel ||
        configuredVideoFramePatterns.some((pattern) => pattern.test(value));
    };

    const videos = [];
    for (const element of document.querySelectorAll("video")) {
      if (!isVisible(element)) continue;

      const elementSources = new Set();
      const srcAttribute = element.getAttribute("src") || "";
      const directSrc = element.currentSrc ||
        (srcAttribute && srcAttribute !== "about:blank" ? element.src : "") ||
        element.getAttribute("data-src") || "";
      if (directSrc) elementSources.add(directSrc);

      for (const source of element.querySelectorAll("source[src], source[data-src]")) {
        const src = source.src || source.getAttribute("data-src") || "";
        if (src) elementSources.add(src);
      }
      for (const src of elementSources) videos.push({ src });
    }

    for (const element of document.querySelectorAll("iframe[src], iframe[data-src]")) {
      if (!isVisible(element)) continue;
      const srcAttribute = element.getAttribute("src") || "";
      const src = srcAttribute && srcAttribute !== "about:blank"
        ? element.src
        : element.getAttribute("data-src") || "";
      if (src && isVideoEmbed(src, element)) videos.push({ src });
    }

    // De-duplicate source references within one player, but preserve separate
    // visible player elements as separate occurrences.
    const uniqueVideos = videos.filter((item) => item.src);

    const downloadExtensions = (config.downloadExtensions || [
      "pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "csv", "zip"
    ]).map((extension) => extension.toLowerCase().replace(/^\./, ""));
    const downloadPattern = new RegExp(
      "\\.(" + downloadExtensions.join("|") + ")(?:$|[?#])",
      "i"
    );
    const downloads = links
      .filter((item) => downloadPattern.test(item.href))
      .map((item) => ({ text: item.label, href: item.href }));

    return {
      text,
      links,
      buttons,
      assets: allImages,
      images: allImages,
      textDetails,
      videos: uniqueVideos,
      downloads,
      pageTitle: document.title,
      pageUrl: location.href
    };
  }, options);
}

function normalizeTextForComparison(value = "") {
  return normalizeText(value);
}

function tokens(value) {
  // Case-insensitive tokens are used only to detect likely wording changes.
  // exactTokens() remains case-sensitive, so case-only changes are still FAIL.
  return normalizeText(value)
    .toLocaleLowerCase()
    .match(/[\p{L}\p{N}]+|[^\p{L}\p{N} ]/gu) || [];
}

function exactTokens(value) {
  // Preserve case and punctuation for strict exact-text matching.
  return normalizeText(value)
    .match(/[\p{L}\p{N}]+|[^\p{L}\p{N} ]/gu) || [];
}

function lcsLength(left, right) {
  let previous = new Array(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i++) {
    const current = new Array(right.length + 1).fill(0);
    for (let j = 1; j <= right.length; j++) {
      current[j] = left[i - 1] === right[j - 1]
        ? previous[j - 1] + 1
        : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[right.length];
}

export function compareText(expected = [], actual = [], threshold = 0.5, maxMergeBlocks = 8) {
  const stream = [];
  actual.forEach((block, blockIndex) => {
    const originalTokens = exactTokens(block);
    originalTokens.forEach((value, index) => {
      stream.push({
        value,
        normalizedValue: value.toLocaleLowerCase(),
        exactValue: value,
        blockIndex
      });
    });
  });

  const usedTokens = new Set();
  const output = new Array(expected.length);
  const expectedItems = expected
    .map((text, index) => ({
      text,
      index,
      words: tokens(text),
      exactWords: exactTokens(text)
    }))
    .sort((a, b) => b.words.length - a.words.length);

  // Reserve exact whole-block matches before searching inside larger blocks.
  // This matters for short repeated labels such as "Sponsored Products":
  // they may also appear inside a different card heading earlier on the page.
  const matchedWholeBlocks = new Set();
  for (const item of expectedItems) {
    const wholeBlockIndex = actual.findIndex((block, blockIndex) =>
      !matchedWholeBlocks.has(blockIndex) &&
      normalizeTextForComparison(block) === normalizeTextForComparison(item.text)
    );

    if (wholeBlockIndex === -1) continue;
    matchedWholeBlocks.add(wholeBlockIndex);
    for (let index = 0; index < stream.length; index++) {
      if (stream[index].blockIndex === wholeBlockIndex) usedTokens.add(index);
    }
    output[item.index] = {
      type: "TEXT",
      status: "PASS",
      expected: item.text,
      actual: actual[wholeBlockIndex],
      similarity: 1
    };
  }

  // Reserve complete blocks that differ only by letter case before
  // attempting phrase or fuzzy matching. Without this pass, a short heading
  // such as "Out-of-home Ads" can be consumed as a near-match for a longer
  // heading that merely contains the same words.
  for (const item of expectedItems) {
    if (output[item.index]) continue;

    const expectedCaseFolded = normalizeTextForComparison(item.text).toLocaleLowerCase();
    const wholeBlockIndex = actual.findIndex((block, blockIndex) =>
      !matchedWholeBlocks.has(blockIndex) &&
      normalizeTextForComparison(block).toLocaleLowerCase() === expectedCaseFolded
    );

    if (wholeBlockIndex === -1) continue;

    matchedWholeBlocks.add(wholeBlockIndex);
    for (let index = 0; index < stream.length; index++) {
      if (stream[index].blockIndex === wholeBlockIndex) usedTokens.add(index);
    }

    output[item.index] = {
      type: "TEXT",
      status: "FAIL",
      expected: item.text,
      actual: actual[wholeBlockIndex],
      similarity: 1
    };
  }

  // Then reserve exact phrases within the remaining visible text stream.
  // Whole-block matches above take priority over substring matches.
  for (const item of expectedItems) {
    if (output[item.index]) continue;
    if (!item.words.length) {
      output[item.index] = {
        type: "TEXT", status: "PASS", expected: item.text, actual: item.text, similarity: 1
      };
      continue;
    }

    let exact = null;
    for (let start = 0; start <= stream.length - item.exactWords.length; start++) {
      const end = start + item.exactWords.length - 1;
      if (usedTokens.has(start)) continue;
      if (stream[end].blockIndex - stream[start].blockIndex >= maxMergeBlocks) continue;

      let matches = true;
      for (let offset = 0; offset < item.exactWords.length; offset++) {
        if (usedTokens.has(start + offset) ||
            stream[start + offset].exactValue !== item.exactWords[offset]) {
          matches = false;
          break;
        }
      }

      if (matches) {
        // An exact phrase may span several complete semantic blocks, but it
        // must not match only part of a block. Otherwise "Copy." could PASS
        // inside "Copy.." and leave the extra period as a misleading EXTRA.
        const firstBlock = stream[start].blockIndex;
        const lastBlock = stream[end].blockIndex;
        const startsAtBlockBoundary =
          start === 0 || stream[start - 1].blockIndex !== firstBlock;
        const endsAtBlockBoundary =
          end === stream.length - 1 || stream[end + 1].blockIndex !== lastBlock;

        if (startsAtBlockBoundary && endsAtBlockBoundary) {
          exact = { start, end };
          break;
        }
      }
    }

    if (exact) {
      for (let index = exact.start; index <= exact.end; index++) usedTokens.add(index);
      const matchedBlockIndexes = [...new Set(
        stream.slice(exact.start, exact.end + 1).map((token) => token.blockIndex)
      )];
      output[item.index] = {
        type: "TEXT",
        status: "PASS",
        expected: item.text,
        actual: matchedBlockIndexes.map((blockIndex) => actual[blockIndex] || "").join(" "),
        similarity: 1
      };
    }
  }

  // Then identify near-matches among the remaining visible text. A near-match
  // is always FAIL, never PASS; a small wording change remains a real defect.
  for (const item of expectedItems) {
    if (output[item.index] || !item.words.length) continue;

    let best = null;
    // Page authors may shorten a full sentence substantially. Allow smaller
    // candidate windows, but require a meaningful token overlap and similarity
    // before classifying the content as a wording change.
    const minLength = Math.max(1, Math.floor(item.words.length * 0.35));
    const maxLength = Math.max(minLength, Math.ceil(item.words.length * 1.3));

    for (let start = 0; start < stream.length; start++) {
      if (usedTokens.has(start)) continue;

      for (let length = minLength; length <= maxLength; length++) {
        const end = start + length - 1;
        if (end >= stream.length) break;
        if (stream[end].blockIndex - stream[start].blockIndex >= maxMergeBlocks) break;

        let overlapsUsed = false;
        for (let index = start; index <= end; index++) {
          if (usedTokens.has(index)) {
            overlapsUsed = true;
            break;
          }
        }
        if (overlapsUsed) break;

        const candidate = stream.slice(start, end + 1).map((token) => token.normalizedValue);
        const common = lcsLength(item.words, candidate);
        const recall = common / item.words.length;
        const precision = common / candidate.length;
        const score = precision + recall === 0
          ? 0
          : (2 * precision * recall) / (precision + recall);

        if (!best || score > best.score) best = { start, end, score, common };
      }
    }

    // Require at least three shared tokens (or all tokens for very short
    // phrases) as well as the similarity threshold. This avoids classifying
    // unrelated copy with a single common word as a wording mismatch.
    if (!best || best.score < threshold || best.common < Math.min(item.words.length <= 3 ? 2 : 3, item.words.length)) {
      output[item.index] = {
        type: "TEXT", status: "MISSING", expected: item.text, actual: ""
      };
      continue;
    }

    // A near-match means this visible block represents the expected content,
    // but its wording differs. Consume the complete source block(s), not just
    // the matching token window, so unmatched prefixes/suffixes are not
    // misleadingly emitted as separate EXTRA rows.
    const firstBlock = stream[best.start].blockIndex;
    const lastBlock = stream[best.end].blockIndex;
    const blockIndexes = new Set();
    for (let index = best.start; index <= best.end; index++) {
      blockIndexes.add(stream[index].blockIndex);
    }
    for (let index = 0; index < stream.length; index++) {
      if (stream[index].blockIndex >= firstBlock &&
          stream[index].blockIndex <= lastBlock &&
          blockIndexes.has(stream[index].blockIndex)) {
        usedTokens.add(index);
      }
    }
    const actualText = [...blockIndexes]
      .map((blockIndex) => actual[blockIndex] || "")
      .join(" ");

    output[item.index] = {
      type: "TEXT",
      status: "FAIL",
      expected: item.text,
      actual: actualText,
      similarity: Number(best.score.toFixed(3))
    };
  }

  const results = output.filter(Boolean);

  // Anything visible in the target page that was not consumed by an expected phrase is
  // reported as EXTRA, including prefixes/suffixes around matched copy.
  const unusedByBlock = new Map();
  stream.forEach((token, index) => {
    if (usedTokens.has(index)) return;
    const values = unusedByBlock.get(token.blockIndex) || [];
    values.push(token.value);
    unusedByBlock.set(token.blockIndex, values);
  });

  for (const [blockIndex, values] of unusedByBlock) {
    const blockTokenIndexes = stream
      .map((token, index) => token.blockIndex === blockIndex ? index : -1)
      .filter((index) => index >= 0);
    const entireBlockIsExtra = blockTokenIndexes.every((index) => !usedTokens.has(index));
    const extraText = entireBlockIsExtra
      ? (actual[blockIndex] || "").trim()
      : values.join(" ").trim();

    if (extraText) {
      results.push({
        type: "TEXT",
        status: "EXTRA",
        expected: "",
        actual: extraText,
        actualBlockIndex: blockIndex
      });
    }
  }

  return results;
}

function applyPathMappings(pathname, mappings = []) {
  let output = pathname;

  for (const mapping of mappings) {
    if (mapping.pattern) {
      output = output.replace(new RegExp(mapping.pattern, mapping.flags || ""), mapping.replacement ?? "");
      continue;
    }

    if (typeof mapping.from === "string") {
      const prefix = mapping.from.replace(/\/+$/, "");
      if (output === prefix || output.startsWith(prefix + "/")) {
        output = (mapping.to ?? "") + output.slice(prefix.length);
      }
    }
  }

  return output;
}

function canonicalUrl(value, options = {}) {
  if (!value) return "";
  try {
    const url = new URL(value, options.baseOrigin || "https://comparison.invalid");
    let pathname = applyPathMappings(decodeURIComponent(url.pathname), options.pathMappings || []);

    for (const extension of options.stripExtensions || []) {
      const suffix = extension.startsWith(".") ? extension : "." + extension;
      if (pathname.toLowerCase().endsWith(suffix.toLowerCase())) {
        pathname = pathname.slice(0, -suffix.length);
        break;
      }
    }

    if (options.stripTrailingSlash !== false) pathname = pathname.replace(/\/+$/, "") || "/";
    for (const parameter of options.ignoreQueryParams || []) url.searchParams.delete(parameter);
    url.searchParams.sort();

    const pairedHosts = new Set((options.pairedOrigins || []).map((origin) => {
      try { return new URL(origin).host.toLowerCase(); }
      catch { return ""; }
    }).filter(Boolean));
    const host = options.compareHost === false
      ? ""
      : (pairedHosts.has(url.host.toLowerCase()) ? "paired-site" : url.host.toLowerCase());

    return host + pathname +
      (options.compareQuery === false ? "" : url.search) +
      (options.compareHash === false ? "" : url.hash);
  } catch {
    return String(value).toLowerCase();
  }
}

function getSideUrlOptions(options = {}, side = "expected") {
  const alias = side === "actual" ? "candidate" : "reference";
  const sideOptions = options[side] || options[alias] || {};

  return {
    ...options,
    ...sideOptions,
    pathMappings: sideOptions.pathMappings || options.pathMappings || []
  };
}

export function compareLinks(expected = [], actual = [], options = {}) {
  const expectedOptions = getSideUrlOptions(options, "expected");
  const actualOptions = getSideUrlOptions(options, "actual");
  const normalize = (item, sideOptions) => ({
    ...item,
    label: item.label ?? item.text ?? "",
    key: canonicalUrl(item.href || "", sideOptions)
  });

  const expectedItems = expected.map((item) => normalize(item, expectedOptions));
  const actualItems = actual.map((item) => normalize(item, actualOptions));
  const unmatched = new Set(actualItems.map((_, index) => index));
  const results = [];

  for (const item of expectedItems) {
    const sameLabelAndUrl = [...unmatched].find((index) =>
      actualItems[index].key === item.key &&
      normalizeTextForComparison(actualItems[index].label) === normalizeTextForComparison(item.label)
    );
    const sameUrl = [...unmatched].find((index) => actualItems[index].key === item.key);
    const sameLabel = [...unmatched].find((index) =>
      normalizeTextForComparison(actualItems[index].label) === normalizeTextForComparison(item.label)
    );
    const match = sameLabelAndUrl ?? sameUrl ?? sameLabel;

    if (match === undefined) {
      results.push({ type: "LINK", status: "MISSING", expected: item.label + " | " + item.href, actual: "" });
      continue;
    }

    unmatched.delete(match);
    const actualItem = actualItems[match];
    const labelMatches = normalizeTextForComparison(item.label) === normalizeTextForComparison(actualItem.label);
    const urlMatches = item.key === actualItem.key;
    results.push({
      type: "LINK",
      status: labelMatches && urlMatches ? "PASS" : "FAIL",
      expected: item.label + " | " + item.href,
      actual: actualItem.label + " | " + actualItem.href
    });
  }

  for (const index of unmatched) {
    results.push({
      type: "LINK",
      status: "EXTRA",
      expected: "",
      actual: actualItems[index].label + " | " + actualItems[index].href
    });
  }
  return results;
}

function normalizedResourcePath(value, options = {}) {
  try {
    const url = new URL(value, options.baseOrigin || "https://comparison.invalid");
    let pathname = applyPathMappings(decodeURIComponent(url.pathname), options.pathMappings || []);
    for (const rule of options.identityPatterns || []) {
      pathname = pathname.replace(new RegExp(rule.pattern, rule.flags || ""), rule.replacement ?? "");
    }
    for (const extension of options.stripExtensions || []) {
      const suffix = extension.startsWith(".") ? extension : "." + extension;
      if (pathname.toLowerCase().endsWith(suffix.toLowerCase())) pathname = pathname.slice(0, -suffix.length);
    }
    if (options.stripTrailingSlash !== false) pathname = pathname.replace(/\/+$/, "") || "/";
    for (const parameter of options.ignoreQueryParams || []) url.searchParams.delete(parameter);
    url.searchParams.sort();
    const pairedHosts = new Set((options.pairedOrigins || []).map((origin) => {
      try { return new URL(origin).host.toLowerCase(); }
      catch { return ""; }
    }).filter(Boolean));
    const host = options.compareHost === false
      ? ""
      : (pairedHosts.has(url.host.toLowerCase()) ? "paired-site" : url.host.toLowerCase());
    return host + pathname +
      (options.compareQuery === false ? "" : url.search) +
      (options.compareHash === false ? "" : url.hash);
  } catch {
    return String(value).toLowerCase();
  }
}

export function compareResourceUrls(expected = [], actual = [], type = "IMAGE", options = {}) {
  const expectedOptions = getSideUrlOptions(options, "expected");
  const actualOptions = getSideUrlOptions(options, "actual");
  const unmatched = new Set(actual.map((_, index) => index));
  const results = [];

  for (const item of expected) {
    const expectedKey = normalizedResourcePath(item.src, expectedOptions);
    const match = [...unmatched].find((index) =>
      normalizedResourcePath(actual[index].src, actualOptions) === expectedKey
    );

    if (match === undefined) {
      results.push({ type, status: "MISSING", expected: item.src, actual: "" });
      continue;
    }

    unmatched.delete(match);
    results.push({ type, status: "PASS", expected: item.src, actual: actual[match].src });
  }

  for (const index of unmatched) {
    results.push({ type, status: "EXTRA", expected: "", actual: actual[index].src });
  }
  return results;
}

export function compareAssets(expected = [], actual = [], options = {}) {
  return compareResourceUrls(expected, actual, "IMAGE", options);
}

export function compareButtons(expected = [], actual = [], options = {}) {
  const expectedOptions = getSideUrlOptions(options, "expected");
  const actualOptions = getSideUrlOptions(options, "actual");
  const remaining = new Set(actual.map((_, index) => index));
  const results = [];

  for (const item of expected) {
    const label = normalizeTextForComparison(item.label ?? item.text ?? "");
    const expectedUrl = item.href || "";
    const expectedKey = canonicalUrl(expectedUrl, expectedOptions);
    const matchByBoth = [...remaining].find((index) =>
      normalizeTextForComparison(actual[index].label ?? actual[index].text ?? "") === label &&
      canonicalUrl(actual[index].href || "", actualOptions) === expectedKey
    );
    const matchByLabel = label ? [...remaining].find((index) =>
      normalizeTextForComparison(actual[index].label ?? actual[index].text ?? "") === label
    ) : undefined;
    const matchByUrl = expectedUrl ? [...remaining].find((index) =>
      canonicalUrl(actual[index].href || "", actualOptions) === expectedKey
    ) : undefined;
    const match = matchByBoth ?? matchByLabel ?? matchByUrl;

    if (match === undefined) {
      results.push({ type: "BUTTON", status: "MISSING", expected: label + (expectedUrl ? " | " + expectedUrl : ""), actual: "" });
      continue;
    }

    remaining.delete(match);
    const actualItem = actual[match];
    const actualUrl = actualItem.href || "";
    const labelMatches = label === normalizeTextForComparison(actualItem.label ?? actualItem.text ?? "");
    const urlMatches = expectedKey === canonicalUrl(actualUrl, actualOptions);
    results.push({
      type: "BUTTON",
      status: labelMatches && urlMatches ? "PASS" : "FAIL",
      expected: label + (expectedUrl ? " | " + expectedUrl : ""),
      actual: (actualItem.label ?? actualItem.text ?? "") + (actualUrl ? " | " + actualUrl : "")
    });
  }

  for (const index of remaining) {
    const item = actual[index];
    results.push({
      type: "BUTTON",
      status: "EXTRA",
      expected: "",
      actual: (item.label ?? item.text ?? "") + (item.href ? " | " + item.href : "")
    });
  }
  return results;
}

export function compareVideos(expected = [], actual = [], options = {}) {
  return compareResourceUrls(expected, actual, "VIDEO", options);
}

export function compareDownloads(expected = [], actual = [], options = {}) {
  return compareLinks(expected, actual, options).map((result) => ({ ...result, type: "DOWNLOAD" }));
}
