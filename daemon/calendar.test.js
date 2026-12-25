import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCalendar, readCalendars, readLink, calendarText } from "./calendar.js";

const NY = `BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:DAYLIGHT
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
TZNAME:EDT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
TZNAME:EST
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
END:STANDARD
END:VTIMEZONE`;
const ev = (lines) => `BEGIN:VEVENT\n${lines.join("\n")}\nEND:VEVENT`;
const cal = (...events) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Google Inc//Google Calendar 70.9054//EN", NY, ...events, "END:VCALENDAR", ""].join("\n").replace(/\n/g, "\r\n");
const from = new Date(2026, 11, 20).getTime();
const to = new Date(2027, 0, 10).getTime();

const flight = ev(["DTSTART:20261223T150000Z", "DTEND:20261223T170000Z", "UID:abc123@google.com", "SUMMARY:Flight to Springfield (ZZ 100)", "LOCATION:Airport", "STATUS:CONFIRMED"]);

test("events from emails, all-day, declined, cancelled and out of range", () => {
  const got = parseCalendar(cal(
    flight,
    ev(["DTSTART;VALUE=DATE:20270101", "DTEND;VALUE=DATE:20270102", "UID:day@google.com", "SUMMARY:Holiday"]),
    ev(["DTSTART:20261222T150000Z", "DTEND:20261222T160000Z", "UID:no@google.com", "SUMMARY:Skip", "ATTENDEE;PARTSTAT=DECLINED:mailto:Me@x.com"]),
    ev(["DTSTART:20261222T150000Z", "DTEND:20261222T160000Z", "UID:gone@google.com", "SUMMARY:Gone", "STATUS:CANCELLED"]),
    ev(["DTSTART:20200101T150000Z", "DTEND:20200101T160000Z", "UID:old@google.com", "SUMMARY:Old"]),
  ), from, to, "me@x.com");
  assert.deepEqual(got.map((e) => [e.title, e.start, e.my_status]), [
    ["Flight to Springfield (ZZ 100)", "2026-12-23T15:00:00.000Z", undefined], ["Holiday", "2027-01-01", undefined], ["Skip", "2026-12-22T15:00:00.000Z", "declined"]]);
  assert.equal(got[0].event_id, "abc123");
});

test("repeats keep their local time, skip removed dates, and follow a moved one", () => {
  const got = parseCalendar(cal(
    ev(["DTSTART;TZID=America/New_York:20260706T093000", "DTEND;TZID=America/New_York:20260706T100000", "RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE;TZID=America/New_York:20261228T093000", "UID:s@google.com", "SUMMARY:Standup"]),
    ev(["DTSTART;TZID=America/New_York:20261222T140000", "DTEND;TZID=America/New_York:20261222T143000", "RECURRENCE-ID;TZID=America/New_York:20261221T093000", "UID:s@google.com", "SUMMARY:Standup, moved"]),
  ), from, to);
  assert.deepEqual(got.map((e) => [e.title, e.start]).sort((a, b) => (a[1] < b[1] ? -1 : 1)), [["Standup, moved", "2026-12-22T19:00:00.000Z"], ["Standup", "2027-01-04T14:30:00.000Z"]]);
});

const links = [{ email: "me@x.com", url: "https://calendar.google.com/calendar/ical/me%40x.com/private-SECRET/basic.ics" }];
const superhuman = async (_h, fn) => fn(async (name, a) =>
  name === "list_accounts" ? { accounts: [{ accountEmail: "me@x.com" }, { accountEmail: "work@y.com" }] }
  : name === "list_calendars" ? { calendars: [{ calendar_id: a.acting_email, name: a.acting_email, primary: true }, ...(a.acting_email === "me@x.com" ? [{ calendar_id: "p", name: "Parties", primary: false }, { calendar_id: "en#holiday@x", name: "H", primary: false }] : [])] }
  : { events: [{ title: `From ${a.calendar_id}`, start: "2026-12-26T15:00:00-05:00", end: "2026-12-26T16:00:00-05:00" }] });

test("links for main calendars, Superhuman for the rest, and a broken link falls back", async () => {
  const good = await readCalendars("", from, to, { superhuman, links, get: async () => cal(flight) });
  assert.deepEqual(good.events.map((e) => [e.title, e.calendar]), [["Flight to Springfield (ZZ 100)", "me@x.com"], ["From p", "Parties"], ["From work@y.com", "work@y.com"]]);
  assert.match(calendarText(good), /Wednesday, December 23, 2026\n- 10:00 AM to 12:00 PM: Flight/);
  const bad = await readCalendars("", from, to, { superhuman, links, get: async () => { throw new Error("Google answered 404"); } });
  assert.ok(bad.events.some((e) => e.title === "From me@x.com"));
  assert.match(calendarText(bad), /link for me@x\.com failed/);
  assert.doesNotMatch(JSON.stringify(bad), /SECRET/);
  const alone = await readCalendars("", from, to, { superhuman: async () => { throw new Error("down"); }, links, get: async () => cal(flight) });
  assert.equal(alone.events.length, 1);
});

test("only Google's private links are taken", () => {
  assert.equal(readLink(` ${links[0].url}\n`).email, "me@x.com");
  for (const bad of ["", "https://evil.com/calendar/ical/me/private-x/basic.ics", "https://calendar.google.com/calendar/ical/me%40x.com/public/basic.ics"]) assert.equal(readLink(bad), null);
});

test("a moved date belongs only to its own series", () => {
  const event = (uid, day, more) =>
    ["BEGIN:VEVENT", `UID:${uid}@google.com`, `SUMMARY:${uid}`, `DTSTART:${day}T150000Z`, `DTEND:${day}T160000Z`, more, "END:VEVENT"].join("\r\n");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0",
    event("club", "20260105", "RRULE:FREQ=WEEKLY"), event("club", "20260114", "RECURRENCE-ID:20260112T150000Z"),
    event("gym", "20260105", "RRULE:FREQ=WEEKLY"), "END:VCALENDAR", ""].join("\r\n");
  const got = parseCalendar(ics, Date.UTC(2026, 0, 11), Date.UTC(2026, 0, 18)).map((e) => `${e.title} ${e.start.slice(0, 10)}`);
  assert.deepEqual(got.sort(), ["club 2026-01-14", "gym 2026-01-12"]);
});
