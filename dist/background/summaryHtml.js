import "../textDirection.js";
/**
 * escapeHtml is ported verbatim from the former server/utils/escapeHtml.js,
 * including the &#039; form for single quotes.
 */
export function escapeHtml(text) {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}
/** Applies inline formatting (bold) to already-escaped text. */
function renderInline(escapedLine) {
    return escapedLine.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}
/** Converts the subset of Markdown the model produces into safe HTML. */
function renderMarkdown(markdown) {
    const escaped = escapeHtml(markdown);
    const lines = escaped.split(/\r?\n/);
    const parts = [];
    let paragraph = [];
    let listType = null;
    const flushParagraph = () => {
        if (paragraph.length > 0) {
            parts.push(`<p>${renderInline(paragraph.join(" "))}</p>`);
            paragraph = [];
        }
    };
    const closeList = () => {
        if (listType) {
            parts.push(`</${listType}>`);
            listType = null;
        }
    };
    const openList = (type) => {
        if (listType !== type) {
            closeList();
            parts.push(`<${type}>`);
            listType = type;
        }
    };
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
            flushParagraph();
            closeList();
            continue;
        }
        const heading = line.match(/^(#{1,3})\s+(.*)$/);
        if (heading) {
            flushParagraph();
            closeList();
            const level = heading[1].length;
            parts.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
            continue;
        }
        const ordered = line.match(/^\d+\.\s+(.*)$/);
        if (ordered) {
            flushParagraph();
            openList("ol");
            parts.push(`<li>${renderInline(ordered[1])}</li>`);
            continue;
        }
        const unordered = line.match(/^[-*]\s+(.*)$/);
        if (unordered) {
            flushParagraph();
            openList("ul");
            parts.push(`<li>${renderInline(unordered[1])}</li>`);
            continue;
        }
        paragraph.push(line);
    }
    flushParagraph();
    closeList();
    return parts.join("\n");
}
/**
 * Builds the printable summary document as a clean, academic-styled page with
 * subtle brand accents matching the extension. The page is RTL; the summary's
 * direction is decided once from its whole text, for the panel and for print.
 */
export function buildSummaryHtml(summary) {
    const body = renderMarkdown(summary);
    return `<!DOCTYPE html>
<html lang="he" dir="rtl">
  <head>
    <meta charset="UTF-8" />
    <title>AI Lecture Assistant</title>
    <style>
      /* Top and bottom page margins are 0 so Chrome has no room for its own
         header and footer (date, title, URL, page number). The vertical gap
         comes from the .page-gap rows below instead. */
      @page { margin: 0 16mm; }

      * { box-sizing: border-box; }

      body {
        margin: 0;
        padding: 0 36px;
        font-family: "Assistant", "Rubik", -apple-system, BlinkMacSystemFont,
          "Segoe UI", Arial, sans-serif;
        font-size: 15px;
        line-height: 1.85;
        color: #1a1a1a;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }

      /* Single-column layout table: Chrome repeats <thead> and <tfoot> on
         every printed page, so their empty rows give each page a top and
         bottom gap. It adds no borders or spacing of its own. */
      .page {
        width: 100%;
        table-layout: fixed;
        border-collapse: collapse;
        border-spacing: 0;
      }

      .page td {
        padding: 0;
        border: 0;
      }

      .page-gap { height: 20mm; }

      .doc {
        max-width: 760px;
        margin: 0 auto;
      }

      .eyebrow {
        font-size: 20px;
        font-weight: 600;
        line-height: 1.3;
        letter-spacing: 0.8px;
        color: #006b42;
        margin-bottom: 10px;
      }

      .rule {
        height: 3px;
        width: 100%;
        background: linear-gradient(270deg, #006b42 0%, #78cde6 100%);
        border-radius: 2px;
        margin-bottom: 28px;
      }

      h1 {
        font-size: 26px;
        font-weight: 700;
        line-height: 1.35;
        margin: 0 0 20px;
        color: #111;
      }

      h2 {
        font-size: 19px;
        font-weight: 700;
        line-height: 1.4;
        margin: 30px 0 12px;
        padding-inline-start: 12px;
        border-inline-start: 4px solid #006b42;
        color: #1a1a1a;
      }

      h3 {
        font-size: 16px;
        font-weight: 600;
        margin: 22px 0 8px;
        color: #333;
      }

      p { margin: 0 0 14px; }

      ul, ol {
        margin: 0 0 16px;
        padding-inline-start: 24px;
      }

      li {
        margin-bottom: 7px;
        padding-inline-start: 4px;
      }

      ul li::marker { color: #006b42; }
      ol li::marker { color: #006b42; font-weight: 700; }

      strong { font-weight: 700; color: #111; }

      /* Avoid orphaned headings at the bottom of a printed page. */
      h1, h2, h3 { break-after: avoid; }

      /* KaTeX emits a hidden MathML copy for screen readers. Chrome renders
         MathML natively, and here KaTeX's own hiding rule doesn't take effect,
         so force it hidden to avoid a duplicate of every formula in the PDF. */
      .katex-mathml { display: none !important; }

      /* Math is inherently left-to-right; isolate it so it is not reordered by
         the surrounding RTL text flow. As an inline block, a formula moves to
         the next line as one unit, and wraps inside itself only when it is
         wider than the page, which cannot scroll. */
      .katex {
        direction: ltr;
        unicode-bidi: isolate;
        display: inline-block;
        max-width: 100%;
      }

      /* Display formulas keep KaTeX's own block layout. */
      .katex-display > .katex { display: block; }

      .katex-display {
        direction: ltr;
        text-align: center;
      }
    </style>
  </head>
  <body>
    <table class="page" role="presentation">
      <thead><tr><td class="page-gap"></td></tr></thead>
      <tfoot><tr><td class="page-gap"></td></tr></tfoot>
      <tbody>
        <tr>
          <td>
            <div class="doc">
              <div class="eyebrow">AI Lecture Assistant</div>
              <div class="rule"></div>
              <main class="summary-content" dir="${getTextDirection(summary)}">
                ${body}
              </main>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </body>
</html>`;
}
