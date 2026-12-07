import assert from "node:assert/strict";
import { test } from "node:test";
import { israelDay, israelMonth, nextIsraelMidnight, nextIsraelMonthStart } from "../src/time.js";

const at = (iso: string) => new Date(iso);

test("Israel day changes at local midnight (winter, UTC+2)", () => {
    assert.equal(israelDay(at("2026-12-07T21:59:59Z")), "2026-12-07");
    assert.equal(israelDay(at("2026-12-07T22:00:00Z")), "2026-12-08");
    assert.equal(
        nextIsraelMidnight(at("2026-12-07T10:00:00Z")).toISOString(),
        "2026-12-07T22:00:00.000Z"
    );
});

test("Israel day changes at local midnight (summer, UTC+3)", () => {
    assert.equal(israelDay(at("2027-07-01T20:59:59Z")), "2027-07-01");
    assert.equal(israelDay(at("2027-07-01T21:00:00Z")), "2027-07-02");
    assert.equal(
        nextIsraelMidnight(at("2027-07-01T10:00:00Z")).toISOString(),
        "2027-07-01T21:00:00.000Z"
    );
});

test("next midnight across the start of DST (Fri 26 Mar 2027, 23-hour day)", () => {
    // 00:00 Israel standard time on the day clocks move forward at 02:00.
    const start = at("2027-03-25T22:00:00Z");
    assert.equal(israelDay(start), "2027-03-26");
    assert.equal(nextIsraelMidnight(start).toISOString(), "2027-03-26T21:00:00.000Z");
    // Just before the next midnight, already in daylight time.
    assert.equal(
        nextIsraelMidnight(at("2027-03-26T20:59:00Z")).toISOString(),
        "2027-03-26T21:00:00.000Z"
    );
});

test("next midnight across the end of DST (Sun 31 Oct 2027, 25-hour day)", () => {
    // 23:00 daylight time the evening before: midnight is still UTC+3.
    assert.equal(
        nextIsraelMidnight(at("2027-10-30T20:00:00Z")).toISOString(),
        "2027-10-30T21:00:00.000Z"
    );
    // 00:30 daylight time; clocks go back at 02:00, so the next midnight is UTC+2.
    const start = at("2027-10-30T21:30:00Z");
    assert.equal(israelDay(start), "2027-10-31");
    assert.equal(nextIsraelMidnight(start).toISOString(), "2027-10-31T22:00:00.000Z");
});

test("Israel month boundaries, including across DST and the year end", () => {
    assert.equal(israelMonth(at("2027-03-31T20:59:00Z")), "2027-03-01");
    assert.equal(israelMonth(at("2027-03-31T21:00:00Z")), "2027-04-01");
    assert.equal(israelMonth(at("2026-12-31T22:30:00Z")), "2027-01-01");

    assert.equal(
        nextIsraelMonthStart(at("2026-12-07T10:00:00Z")).toISOString(),
        "2026-12-31T22:00:00.000Z"
    );
    // March starts in standard time, April 1 is in daylight time.
    assert.equal(
        nextIsraelMonthStart(at("2027-03-15T12:00:00Z")).toISOString(),
        "2027-03-31T21:00:00.000Z"
    );
    // October starts in daylight time, November 1 is in standard time.
    assert.equal(
        nextIsraelMonthStart(at("2027-10-15T12:00:00Z")).toISOString(),
        "2027-10-31T22:00:00.000Z"
    );
});
