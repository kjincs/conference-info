const encoder = new TextEncoder();

function utcStamp(time) {
  return new Date(time).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function calendarEvent(venue, deadline, label) {
  const allDay = !deadline.at;
  const startsAt = Date.parse(deadline.at || deadline.date);
  const endsAt = startsAt + (allDay ? 86_400_000 : 60_000);
  const format = (time) => allDay ? utcStamp(time).slice(0, 8) : utcStamp(time);
  const cycle = deadline.cycle ? " · " + deadline.cycle : "";
  const name = venue.short || venue.name;
  const edition = venue.edition ? " " + venue.edition : "";
  const title = name + edition + cycle + " · " + label;
  const official = venue.cfp || venue.url;
  const description = [
    venue.name,
    official && "Venue information: " + official,
    deadline.source && deadline.source !== official && "Deadline source: " + deadline.source,
  ].filter(Boolean).join("\n");
  const filename = [venue.id, deadline.kind, deadline.date].join("-");
  const uid = [venue.id, venue.edition, deadline.kind, format(startsAt), deadline.cycle]
    .filter(Boolean).join("-").replace(/[^a-z0-9-]/gi, "-") + "@kjincs.github.io";
  return { title, description, start: format(startsAt), end: format(endsAt), allDay, filename, uid };
}

export function googleCalendarURL(event) {
  const url = new URL("https://calendar.google.com/calendar/r/eventedit");
  url.search = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: event.start + "/" + event.end,
    details: event.description,
  }).toString();
  return url.href;
}

function calendarText(text) {
  return text.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/[,;]/g, "\\$&");
}

function foldLine(line) {
  let octets = 0;
  let folded = "";
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (octets + size > 75) {
      folded += "\r\n ";
      octets = 1;
    }
    folded += character;
    octets += size;
  }
  return folded;
}

export function iCalendar(event, now = Date.now()) {
  const dateType = event.allDay ? ";VALUE=DATE:" : ":";
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Venue Watch//Deadline reminders//EN", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", "UID:" + event.uid, "DTSTAMP:" + utcStamp(now),
    "DTSTART" + dateType + event.start, "DTEND" + dateType + event.end,
    "SUMMARY:" + calendarText(event.title), "DESCRIPTION:" + calendarText(event.description),
    "TRANSP:TRANSPARENT", "END:VEVENT", "END:VCALENDAR", "",
  ].map(foldLine).join("\r\n");
}
