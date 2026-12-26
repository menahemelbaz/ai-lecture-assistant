// Runs both as a content script and as an import of the background, so it has
// no imports or exports and defines a global instead.

/** Text whose letters say nothing about the language: code, then LaTeX. */
const NEUTRAL_TEXT_PATTERN =
  /```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\[a-zA-Z]+/g;

const RTL_LETTERS_PATTERN = /(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}]/gu;
const LATIN_LETTERS_PATTERN = /(?=\p{L})\p{Script=Latin}/gu;

/**
 * The direction of text from the user or the model, by its majority of letters.
 * dir="auto" goes by the first letter only, so Hebrew text that starts with an
 * English term would be shown left-to-right.
 */
globalThis.getTextDirection = (text: string): "ltr" | "rtl" => {
  const prose = text.replace(NEUTRAL_TEXT_PATTERN, " ");
  const rtlCount = prose.match(RTL_LETTERS_PATTERN)?.length ?? 0;
  const latinCount = prose.match(LATIN_LETTERS_PATTERN)?.length ?? 0;

  return latinCount > rtlCount ? "ltr" : "rtl";
};
