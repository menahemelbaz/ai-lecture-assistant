import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWav } from "../src/wav.js";
import { makeWav } from "./helpers.js";

test("measures the duration of an extension-style WAV chunk", () => {
    const result = parseWav(makeWav(5));

    assert.ok(result.ok);
    assert.equal(result.info.sampleRate, 16000);
    assert.equal(result.info.durationSeconds, 5);
});

test("uses the bytes actually present when the header overstates the size", () => {
    const wav = makeWav(5);
    wav.writeUInt32LE(0xffffffff, 40);

    const result = parseWav(wav);

    assert.ok(result.ok);
    assert.equal(result.info.durationSeconds, 5);
});

test("rejects data that is not a WAV file", () => {
    const result = parseWav(Buffer.from("x".repeat(100)));
    assert.equal(result.ok, false);
});

test("rejects stereo audio", () => {
    const wav = makeWav(1);
    wav.writeUInt16LE(2, 22);

    assert.equal(parseWav(wav).ok, false);
});

test("rejects compressed (non-PCM) audio", () => {
    const wav = makeWav(1);
    wav.writeUInt16LE(3, 20);

    assert.equal(parseWav(wav).ok, false);
});
