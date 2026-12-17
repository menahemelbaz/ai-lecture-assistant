// Board capture feasibility test (2.1.0 phase A). Sends every image of a
// folder to POST /v1/board of a running server, in file-name order, and
// writes board-test-report.md INTO THAT FOLDER (full extracted text, tokens,
// cost, latency). Only the totals are printed here.
//
// Usage (server running in another terminal with `npm run dev`):
//   node --env-file=.env scripts/board-test.mjs <folder> [--detail low|high|auto] [--no-previous | --accumulate]
//
//   --detail       image detail for every request (default: the server's
//                  BOARD_IMAGE_DETAIL).
//   (default)      lecture-sequence mode: each request gets, as previousText,
//                  the text returned for the most recent earlier image that
//                  had content.
//   --accumulate   previousText = all text captured so far (its last 4000
//                  characters), closer to appending everything to a transcript.
//   --no-previous  every image is sent on its own.
//
// Auth and URL as in scripts/smoke.mjs: SMOKE_URL (default
// http://localhost:$PORT), SMOKE_TOKEN or DEV_AUTH_TOKEN. Token usage and
// cost come back only with DEV_AUTH_TOKEN (the server's `debug` field); with a
// real session token those columns show "n/a".
//
// Each image uses one board frame of the user's daily quota
// (FREE_DAILY_BOARD_FRAMES). Images must be at most 600 KB: resize larger
// screenshots first, e.g. on macOS:
//   sips -Z 1600 -s format jpeg -s formatOptions 80 in.png --out out.jpg

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE_URL = process.env.SMOKE_URL || `http://localhost:${process.env.PORT || 3000}`;
const TOKEN = process.env.SMOKE_TOKEN || process.env.DEV_AUTH_TOKEN;
const MAX_PREVIOUS_CHARS = 4000;
const REPORT_NAME = "board-test-report.md";

const MIME_BY_EXT = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
};

function usage(message) {
    if (message) {
        console.error(message);
    }
    console.error(
        "Usage: node --env-file=.env scripts/board-test.mjs <folder> [--detail low|high|auto] [--no-previous | --accumulate]"
    );
    process.exit(1);
}

function parseArgs(argv) {
    const options = { folder: null, detail: null, previous: "last" };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];

        if (arg === "--detail") {
            const value = argv[++i];
            if (!["low", "high", "auto"].includes(value)) {
                usage("--detail must be low, high or auto.");
            }
            options.detail = value;
        } else if (arg === "--no-previous") {
            options.previous = "none";
        } else if (arg === "--accumulate") {
            options.previous = "all";
        } else if (arg.startsWith("--")) {
            usage(`Unknown option ${arg}.`);
        } else if (!options.folder) {
            options.folder = arg;
        } else {
            usage(`Unexpected argument ${arg}.`);
        }
    }

    if (!options.folder) {
        usage();
    }

    return options;
}

const options = parseArgs(process.argv.slice(2));

if (!TOKEN) {
    usage("Set DEV_AUTH_TOKEN (in server/.env) or SMOKE_TOKEN.");
}

const folder = path.resolve(options.folder);
const files = (await readdir(folder))
    .filter((name) => MIME_BY_EXT[path.extname(name).toLowerCase()])
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

if (files.length === 0) {
    usage(`No .jpg, .jpeg, .png or .webp files in ${folder}.`);
}

const url = `${BASE_URL}/v1/board${options.detail ? `?detail=${options.detail}` : ""}`;
const results = [];
let lastText = "";
let allText = "";

for (const name of files) {
    const filePath = path.join(folder, name);
    const bytes = await readFile(filePath);
    const mimeType = MIME_BY_EXT[path.extname(name).toLowerCase()];

    let previousText = "";
    if (options.previous === "last") {
        previousText = lastText;
    } else if (options.previous === "all") {
        previousText = allText.slice(-MAX_PREVIOUS_CHARS);
    }

    const payload = { image: bytes.toString("base64"), mimeType };
    if (previousText) {
        payload.previousText = previousText.slice(-MAX_PREVIOUS_CHARS);
    }

    const started = Date.now();
    let status = 0;
    let body = {};
    try {
        const res = await fetch(url, {
            method: "POST",
            headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
        });
        status = res.status;
        body = await res.json().catch(() => ({}));
    } catch (err) {
        body = { ok: false, errorKind: "network", error: err.message };
    }
    const latencyMs = Date.now() - started;

    const result = {
        name,
        sizeBytes: (await stat(filePath)).size,
        previousChars: payload.previousText?.length ?? 0,
        status,
        latencyMs,
        ok: body.ok === true,
        error: body.ok === true ? null : `${body.errorKind ?? "error"}: ${body.error ?? ""}`,
        hasContent: body.hasContent === true,
        kind: body.kind ?? "",
        text: typeof body.text === "string" ? body.text : "",
        usage: body.debug?.usage ?? null,
        costUsd: typeof body.debug?.costUsd === "number" ? body.debug.costUsd : null,
        model: body.debug?.model ?? null,
        detail: body.debug?.detail ?? null,
    };
    results.push(result);

    if (result.ok && result.hasContent) {
        lastText = result.text;
        allText = allText ? `${allText}\n\n${result.text}` : result.text;
    }
}

// ---- Totals ----

const ok = results.filter((r) => r.ok);
const withContent = ok.filter((r) => r.hasContent);
const costed = ok.filter((r) => r.costUsd !== null);
const totalCost = costed.reduce((sum, r) => sum + r.costUsd, 0);
const avgCost = costed.length ? totalCost / costed.length : null;
const avgLatency = ok.length ? ok.reduce((sum, r) => sum + r.latencyMs, 0) / ok.length : null;
const sumUsage = (field) =>
    costed.reduce((sum, r) => sum + (r.usage?.[field] ?? 0), 0);

const usd = (n) => (n === null ? "n/a" : `$${n.toFixed(6)}`);
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

const totals = [
    `Images: ${results.length} (succeeded: ${ok.length}, failed: ${results.length - ok.length})`,
    `With content: ${withContent.length}`,
    `Average latency: ${avgLatency === null ? "n/a" : `${Math.round(avgLatency)} ms`}`,
    `Total cost: ${costed.length ? usd(totalCost) : "n/a"}`,
    `Average cost per frame: ${usd(avgCost)}`,
    `Projected cost per lecture hour (1 frame/min = 60 frames): ${avgCost === null ? "n/a" : usd(avgCost * 60)}`,
];

// ---- Report ----

const settingsModel = ok.find((r) => r.model)?.model ?? "n/a (needs DEV_AUTH_TOKEN)";
const settingsDetail =
    ok.find((r) => r.detail)?.detail ?? (options.detail ? options.detail : "server default");
const previousMode = {
    last: "previous image's text (most recent image with content)",
    all: `all text so far (last ${MAX_PREVIOUS_CHARS} chars)`,
    none: "none (--no-previous)",
}[options.previous];

const lines = [
    "# Board capture test report",
    "",
    "## Settings",
    "",
    `- Date: ${new Date().toISOString()}`,
    `- Server: ${BASE_URL}`,
    `- Model: ${settingsModel}`,
    `- Image detail: ${settingsDetail}${options.detail ? " (--detail)" : ""}`,
    `- previousText: ${previousMode}`,
    `- Folder: ${folder}`,
    "",
    "## Totals",
    "",
    ...totals.map((t) => `- ${t}`),
    `- Tokens (all frames): prompt ${sumUsage("promptTokens")}, cached ${sumUsage("cachedPromptTokens")}, completion ${sumUsage("completionTokens")}, reasoning ${sumUsage("reasoningTokens")}`,
    "",
    "## Per image",
    "",
    "| # | File | Size | Latency | Status | hasContent | kind | Prompt | Completion | Reasoning | Cost |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...results.map((r, i) =>
        [
            i + 1,
            r.name.replace(/\|/g, "\\|"),
            kb(r.sizeBytes),
            `${r.latencyMs} ms`,
            r.ok ? r.status : `${r.status} ${r.error?.split(":")[0]}`,
            r.ok ? r.hasContent : "",
            r.kind,
            r.usage?.promptTokens ?? "n/a",
            r.usage?.completionTokens ?? "n/a",
            r.usage?.reasoningTokens ?? "n/a",
            usd(r.costUsd),
        ].join(" | ").replace(/^/, "| ").replace(/$/, " |")
    ),
    "",
];

for (const [i, r] of results.entries()) {
    lines.push(`### ${i + 1}. ${r.name}`, "");
    lines.push(
        `- Size: ${kb(r.sizeBytes)} · latency ${r.latencyMs} ms · HTTP ${r.status}`,
        `- hasContent: ${r.ok ? r.hasContent : "n/a"} · kind: ${r.kind || "n/a"} · previousText sent: ${r.previousChars} chars`,
        `- Tokens: prompt ${r.usage?.promptTokens ?? "n/a"} (cached ${r.usage?.cachedPromptTokens ?? "n/a"}), completion ${r.usage?.completionTokens ?? "n/a"}, reasoning ${r.usage?.reasoningTokens ?? "n/a"} · cost ${usd(r.costUsd)}`
    );
    if (!r.ok) {
        lines.push(`- Error: ${r.error}`);
    }
    lines.push("");
    if (r.ok && r.hasContent) {
        // Four backticks: the text may itself contain ``` fences.
        lines.push("````markdown", r.text, "````", "");
    } else if (r.ok) {
        lines.push("_(no content)_", "");
    }
}

const reportPath = path.join(folder, REPORT_NAME);
await writeFile(reportPath, lines.join("\n"), "utf8");

console.log("\n" + totals.join("\n"));
console.log(`\nReport: ${reportPath}`);
