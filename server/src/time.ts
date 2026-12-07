// Calendar boundaries in Israel time (Asia/Jerusalem), where the daily quota
// resets at midnight and the free-tier budget at the start of each month.
//
// Israel switches between UTC+2 and UTC+3 (daylight saving time), so the UTC
// instant of local midnight is computed from the zone's real offset on that
// date rather than a fixed one. Israel's DST changes happen at 02:00 local
// time, so midnight itself always exists and is never ambiguous.

const TIME_ZONE = "Asia/Jerusalem";

const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});

interface LocalParts {
    year: number;
    month: number; // 1-12
    day: number;
    hour: number;
    minute: number;
    second: number;
}

function localParts(instant: Date): LocalParts {
    const parts: Record<string, number> = {};

    for (const part of formatter.formatToParts(instant)) {
        if (part.type !== "literal") {
            parts[part.type] = Number(part.value);
        }
    }

    return {
        year: parts.year,
        month: parts.month,
        day: parts.day,
        hour: parts.hour,
        minute: parts.minute,
        second: parts.second,
    };
}

// The zone's offset from UTC at a given instant, in milliseconds.
function offsetMs(instant: Date): number {
    const p = localParts(instant);
    const wallClockAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return wallClockAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

// UTC instant of 00:00 Israel time on the given local date. Month and day may
// overflow (e.g. day 32) and are normalised by Date.UTC.
function israelMidnight(year: number, month: number, day: number): Date {
    const asUtc = Date.UTC(year, month - 1, day);
    // First guess with the offset at that UTC time, then correct once with
    // the offset at the guessed instant (they differ only near a DST change).
    const guess = asUtc - offsetMs(new Date(asUtc));
    return new Date(asUtc - offsetMs(new Date(guess)));
}

function pad(value: number): string {
    return String(value).padStart(2, "0");
}

// Israel calendar date of `now`, as YYYY-MM-DD (the daily_usage.day key).
export function israelDay(now: Date): string {
    const p = localParts(now);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

// First day of the Israel calendar month of `now`, as YYYY-MM-01
// (the monthly_spend.month key).
export function israelMonth(now: Date): string {
    const p = localParts(now);
    return `${p.year}-${pad(p.month)}-01`;
}

// When the daily quota resets: the next midnight in Israel.
export function nextIsraelMidnight(now: Date): Date {
    const p = localParts(now);
    return israelMidnight(p.year, p.month, p.day + 1);
}

// When the free-tier budget resets: 00:00 Israel time on the 1st of next month.
export function nextIsraelMonthStart(now: Date): Date {
    const p = localParts(now);
    return israelMidnight(p.year, p.month + 1, 1);
}
