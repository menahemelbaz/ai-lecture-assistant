// Parses JSON written by the chat model. Its strings often hold LaTeX with a
// single backslash. JSON then reads the start of a command as an escape
// ("\nsubseteq" becomes a newline and "subseteq", which loses the negation) or
// is invalid ("\subseteq"). The raw text is repaired before it is parsed.

/**
 * LaTeX commands that start like a JSON escape (\b \f \n \r \t) and are not
 * plausible as that escape followed by ordinary text: repaired everywhere.
 */
const COMMANDS = new Set(
  `
  backepsilon backsim backslash bar because begin beta beth between bf
  bigcap bigcirc bigcup bigodot bigoplus bigotimes bigsqcup bigstar
  bigtriangledown bigtriangleup biguplus bigvee bigwedge
  bigl bigm bigr bigg biggl biggm biggr binom blacksquare bm bmod boldsymbol
  bot bowtie boxed breve bullet bumpeq
  fallingdotseq fbox flat forall frac frak frown
  nLeftarrow nLeftrightarrow nRightarrow nVDash nVdash nabla natural ncong
  nearrow neg neq newline ngeq ngeqslant ngtr nleftarrow nleftrightarrow nleq
  nleqslant nolimits nonumber notin nprec npreceq nrightarrow nsim nsubseteq
  nsubseteqq nsucc nsucceq nsupseteq nsupseteqq ntriangleleft
  ntrianglelefteq ntriangleright ntrianglerighteq nvDash nvdash nwarrow
  rVert rangle rbrace rbrack rceil rfloor rgroup rho rightarrow rightarrowtail
  rightharpoondown rightharpoonup rightleftarrows rightleftharpoons
  rightrightarrows rightsquigarrow risingdotseq rm rtimes rvert
  tau tbinom textbf textit textnormal textrm textsf textstyle texttt tfrac
  therefore theta thickapprox thicksim tilde times triangle triangledown
  triangleleft trianglelefteq triangleq triangleright trianglerighteq
  twoheadleftarrow twoheadrightarrow
  `
    .trim()
    .split(/\s+/),
);

/**
 * Commands that may also be an escape followed by ordinary text ("\nexists" is
 * a newline before "exists"): repaired only inside a math segment.
 */
const MATH_ONLY_COMMANDS = new Set(
  "big ne nexists ni nless nmid not nparallel nu right tag tan tanh text to top".split(" "),
);

/**
 * One step of the scan. In order: an escaped LaTeX line break (\\ in LaTeX), a
 * math delimiter or dollar with one or two backslashes, a Unicode escape, any
 * other backslash pair, a dollar delimiter, any other character.
 */
const TOKEN = /\\\\\\\\|\\{1,2}[$()[\]]|\\u[0-9a-fA-F]{4}|\\[\s\S]|\$\$|[\s\S]/g;

const LINE_BREAK = String.raw`\\\\`;

/** Math openers and their closers, as LaTeX (one backslash). */
const CLOSERS: Record<string, string> = {
  $: "$",
  $$: "$$",
  "\\(": "\\)",
  "\\[": "\\]",
};

/** The token as LaTeX: a delimiter reads the same with one or two backslashes. */
function asLatex(token: string): string {
  return token.replace(/^\\\\(?=[$()[\]]$)/, "\\");
}

/** "$$" inside inline math is the end of one formula and the start of the next. */
function closes(token: string, closer: string): boolean {
  return token === closer || (closer === "$" && token === "$$");
}

/** Whether the JSON string goes on to close the math segment ("$5" does not). */
function isClosedLater(raw: string, from: number, closer: string): boolean {
  const token = new RegExp(TOKEN);
  token.lastIndex = from;

  for (let match = token.exec(raw); match && match[0] !== '"'; match = token.exec(raw)) {
    if (closes(asLatex(match[0]), closer)) {
      return true;
    }
  }

  return false;
}

function repairBackslashes(raw: string): string {
  // The closer of the math segment the scan is in; null = ordinary text.
  let closer: string | null = null;
  // Whether a formula, or a line of one, starts at this token.
  let atFormulaStart = false;

  return raw.replace(TOKEN, (token: string, offset: number) => {
    const latex = asLatex(token);
    const startsFormula = atFormulaStart;
    atFormulaStart = token === LINE_BREAK;

    if (token === '"') {
      // A JSON string starts or ends: math never continues across it.
      closer = null;
    } else if (closer !== null) {
      if (closes(latex, closer)) {
        closer = latex === closer ? null : closer;
      }
    } else if (
      Object.hasOwn(CLOSERS, latex) &&
      isClosedLater(raw, offset + token.length, CLOSERS[latex])
    ) {
      closer = CLOSERS[latex];
      atFormulaStart = true;
    }

    // Only a single backslash and what follows it may need a repair.
    if (token[0] !== "\\" || token.length > 2 || /["\\/]/.test(token[1])) {
      return token;
    }

    if (!/[bfnrt]/.test(token[1])) {
      return `\\${token}`;
    }

    const name = /^[A-Za-z]+/.exec(raw.slice(offset + 1, offset + 41))![0];
    // A formula cannot start with these relations: "$$\ne^x" is a newline
    // before "e^x".
    const isNewline = startsFormula && (name === "ne" || name === "ni");
    const isCommand =
      COMMANDS.has(name) || (closer !== null && MATH_ONLY_COMMANDS.has(name) && !isNewline);

    return isCommand ? `\\${token}` : token;
  });
}

/** Like JSON.parse (it throws on invalid JSON), after repairing LaTeX backslashes. */
export function parseModelJson(text: string): unknown {
  return JSON.parse(repairBackslashes(text));
}
