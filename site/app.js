import { calendarEvent, googleCalendarURL, iCalendar } from "./calendar.js";

const $ = (selector) => document.querySelector(selector);
const elements = {
  venueList: $("#venue-list"), researchers: $("#researcher-list"), search: $("#search"),
  area: $("#area"), kind: $("#kind"), location: $("#location"), rank: $("#core-rank"), person: $("#person"),
  zone: $("#timezone"), results: $("#results"),
  more: $("#more-venues"),
  dialog: $("#submission"), form: $("#submission-form"), formHelp: $("#submission-help"),
  formError: $("#form-error"),
};
let catalog;
let repository;
let statusFilter = "all";
let lastDeadlineState;
const labels = { upcoming: "Upcoming", journal: "Journal submissions", unannounced: "Awaiting dates", closed: "Closed" };
const kinds = { conference: "Conference", workshop: "Workshop", journal: "Journal" };
// UN M49 regions (unstats.un.org/unsd/methodology/m49/overview/), with TW in Asia for catalog matching.
const regionCountries = {
  us: "US",
  europe: `AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU
           LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA`,
  asia: `AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV
         MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE`,
  other: `AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW IO KE KM LR LS LY MA MG ML
          MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TF TG TN TZ UG YT ZA ZM ZW
          AG AI AR AW BB BL BM BO BQ BR BS BV BZ CA CL CO CR CU CW DM DO EC FK GD GF GL GP GS GT GY HN HT
          JM KN KY LC MF MQ MS MX NI PA PE PM PR PY SR SV SX TC TT UY VC VE VG VI
          AS AU CC CK CX FJ FM GU HM KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS AQ`,
};
const regionByCountry = new Map(Object.entries(regionCountries).flatMap(([region, codes]) =>
  codes.split(/\s+/).map((code) => [code, region])));
const countryNames = new Intl.DisplayNames("en", { type: "region" });
const countryByLocation = new Map([
  ...Array.from(regionByCountry.keys(), (code) => [locationKey(countryNames.of(code)), code]),
  ["usa", "US"], ["united states of america", "US"],
  ["uk", "GB"], ["great britain", "GB"], ["england", "GB"], ["scotland", "GB"],
  ["wales", "GB"], ["northern ireland", "GB"], ["the netherlands", "NL"], ["czech republic", "CZ"],
  ["korea", "KR"], ["republic of korea", "KR"], ["hong kong", "HK"], ["hong kong sar", "HK"],
  ["macao", "MO"], ["macau", "MO"], ["uae", "AE"], ["turkey", "TR"], ["turkiye", "TR"],
  ["ivory coast", "CI"],
]);
// These region names and abbreviations can identify a US venue when the country is omitted.
const usRegions = new Set([
  "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware",
  "district of columbia", "florida", "hawaii", "idaho", "illinois", "indiana", "iowa", "kansas",
  "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan", "minnesota",
  "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey",
  "new mexico", "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon",
  "pennsylvania", "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah",
  "vermont", "virginia", "washington", "west virginia", "wisconsin", "wyoming",
  ..."ak ct dc fl hi ia ks mi nd nj nm nv ny oh ok or ri tx ut vt wa wi wv wy".split(" "),
]);
const deadlineLabels = { paper: "Paper deadline", abstract: "Abstract deadline", registration: "Registration" };
const statuses = Object.keys(labels);
const dayMs = 86400000;
const pageSize = 24;
let visibleLimit = pageSize;

function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function officialURL(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
  return null;
}

function link(label, url, className) {
  const anchor = el("a", className, label);
  const safe = officialURL(url);
  if (!safe) return el("span", className, label);
  anchor.href = safe.href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}

function dateLabel(value, settings = {}) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC", ...settings,
  }).format(new Date(value));
}

function displayDeadline(deadline) {
  if (!deadline.at || elements.zone.value === "official") {
    return [dateLabel(deadline.date), deadline.time, deadline.zone].filter(Boolean).join(" · ");
  }
  const timeZone = elements.zone.value === "UTC" ? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone;
  return dateLabel(deadline.at, { timeZone, hour: "numeric", minute: "numeric", timeZoneName: "short" });
}

function displayEvent(venue) {
  if (!venue.start) return "";
  if (!venue.end || venue.start === venue.end) return dateLabel(venue.start);
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
  return formatter.formatRange(new Date(venue.start), new Date(venue.end));
}

function locationKey(value) {
  return value.trim().toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/’/g, "'").replace(/\./g, "");
}

function locationRegion(location) {
  if (!location || /^n\/?a\.?$/i.test(location.trim())) return "";
  const parts = location.split(/[(),]/).map(locationKey).filter(Boolean);
  const place = parts.at(-1) || "";
  const country = countryByLocation.get(place) || place.toUpperCase();
  return regionByCountry.get(country) || (usRegions.has(place) ? "us" : "");
}

function matchesLocation(location, filter) {
  if (!filter) return true;
  const region = locationRegion(location);
  return filter === "non-us" ? Boolean(region) && region !== "us" : region === filter;
}

function cutoff(deadline, upcoming) {
  if (deadline.at) return Date.parse(deadline.at);
  return upcoming ? Date.parse(deadline.date) : Date.parse(deadline.date) + dayMs * 1.5;
}

function closedForMoreThanTwoMonths(date, closedAt, now) {
  const closingDay = new Date(date);
  // Keep the cutoff's time relative to the official date, including any time-zone offset.
  const offset = closedAt - closingDay.getTime();
  const visibleUntil = new Date(Date.UTC(closingDay.getUTCFullYear(), closingDay.getUTCMonth() + 3, 0));
  visibleUntil.setUTCDate(Math.min(closingDay.getUTCDate(), visibleUntil.getUTCDate()));
  return now > visibleUntil.getTime() + offset;
}

function classify(venue, now) {
  const papers = venue.deadlines.filter((item) => item.kind === "paper");
  const next = papers.find((item) => cutoff(item, true) > now);
  if (next) return { status: "upcoming", deadline: next };
  const abstracts = venue.deadlines.filter((item) => item.kind === "abstract");
  const abstract = abstracts.find((item) => cutoff(item, true) > now);
  if (abstract) return { status: "upcoming", deadline: abstract };
  const mostRecent = [...papers, ...abstracts].reduce((latest, deadline) =>
    !latest || cutoff(deadline, false) > cutoff(latest, false) ? deadline : latest, undefined);
  if (!mostRecent && venue.kind === "journal") return { status: "journal" };
  // An event's end gives an upper bound when the submission date is missing.
  const eventEnd = venue.end || (venue.archived && Number.isInteger(venue.edition) ? `${venue.edition}-12-31` : "");
  const closing = mostRecent || (eventEnd && { date: eventEnd });
  if (closing) {
    const closedAt = cutoff(closing, false);
    if (closedAt <= now) {
      const status = closedForMoreThanTwoMonths(closing.date, closedAt, now) ? "hidden" : "closed";
      return { status, deadline: mostRecent };
    }
  }
  if (venue.archived) return { status: "closed" };
  return { status: "unannounced", deadline: mostRecent };
}

function countdown(at, now) {
  const minutes = Math.max(0, Math.ceil((Date.parse(at) - now) / 60000));
  return `${Math.floor(minutes / 1440)}d ${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function authorTags(ids) {
  const tags = el("span", "authors");
  for (const id of ids) {
    const person = catalog.researchers.find((entry) => entry.id === id);
    if (person) tags.append(el("span", `group-chip group-chip-${id}`, person.name));
  }
  return tags;
}

function details(label, className) {
  const element = el("details", className);
  const summary = el("summary", "", label);
  const content = el("div", "detail-body");
  element.append(summary, content);
  return { element, summary, content };
}

function latestPublications(venue) {
  const latest = new Map();
  for (const paper of venue.publications) {
    for (const author of paper.people) {
      const previous = latest.get(author);
      if (!previous || paper.year > previous.year ||
          (paper.year === previous.year && paper.title.localeCompare(previous.title, "en") < 0)) {
        latest.set(author, paper);
      }
    }
  }
  return latest;
}

function addCalendarActions(container, venue, deadline, now) {
  const closesAt = cutoff(deadline, false);
  if (deadline.tentative || closesAt <= now) return;
  const event = calendarEvent(venue, deadline, deadlineLabels[deadline.kind]);
  const actions = el("div", "calendar-actions");
  actions.dataset.calendarUntil = closesAt;
  actions.setAttribute("role", "group");
  actions.setAttribute("aria-label", "Add " + event.title + " to calendar");
  const download = el("a", "calendar-action", "Download .ics");
  download.href = "data:text/calendar;charset=utf-8," + encodeURIComponent(iCalendar(event, now));
  download.download = event.filename + ".ics";
  actions.append(download, link("Add to Google Calendar ↗", googleCalendarURL(event), "calendar-action"));
  container.append(actions);
}

function renderVenue(venue, state, now) {
  const article = el("article", "venue-card");
  article.dataset.venue = venue.id;
  const main = el("div", "venue-main");
  const intro = el("div");
  const badges = el("div", "venue-top");
  const area = catalog.areas.find((item) => item.id === venue.area);
  badges.append(el("span", "pill kind", kinds[venue.kind || "conference"]),
    el("span", "pill area", area?.label || venue.area));
  if (venue.coreRank) badges.append(link("CORE " + venue.coreRank.grade, venue.coreRank.source, "pill rank"));
  if (state.status !== "journal") badges.append(el("span", `pill ${state.status}`, venue.archived ? "Archived" : labels[state.status]));
  const official = el("div", "venue-links");
  if (venue.url) official.append(link(venue.kind === "journal" ? "Journal website ↗" : "Official website ↗", venue.url));
  if (venue.bibliography) official.append(link("Proceedings ↗", venue.bibliography));
  if (venue.cfp && venue.cfp !== venue.url) official.append(link("Call for papers ↗", venue.cfp));
  intro.append(badges, el("h3", "", [venue.short || venue.name, venue.edition].filter(Boolean).join(" ")));
  if (venue.short && venue.short !== venue.name) intro.append(el("p", "full-name", venue.name));
  const event = el("p", "event-meta");
  for (const value of [displayEvent(venue), venue.location].filter(Boolean)) event.append(el("span", "", value));
  if (event.childElementCount) intro.append(event);
  if (official.childElementCount) intro.append(official);

  const date = el("div", "deadline-card");
  const deadline = state.deadline;
  if (deadline) {
    date.append(el("p", "deadline-label", [deadline.cycle, deadlineLabels[deadline.kind]].filter(Boolean).join(" · ")));
    if (deadline.tentative) {
      date.append(el("p", "deadline-state", "Tentative date"));
    } else if (state.status === "upcoming" && deadline.at) {
      const timer = el("span", "countdown", countdown(deadline.at, now));
      timer.dataset.at = deadline.at;
      date.append(timer);
    } else {
      const label = state.status === "closed" ? "Submissions closed" : "Confirm deadline time";
      date.append(el("p", "deadline-state", state.status === "upcoming" ? "Date announced" : label));
    }
    date.append(el("p", "deadline-date", displayDeadline(deadline)));
    addCalendarActions(date, venue, deadline, now);
    if (deadline.kind === "paper") {
      const abstract = venue.deadlines.find((item) => item.kind === "abstract" && item.cycle === deadline.cycle && item.date <= deadline.date);
      if (abstract) {
        const qualifier = abstract.tentative ? " (tentative)" : "";
        date.append(el("p", "submission-meta", `Abstract deadline${qualifier} · ${displayDeadline(abstract)}`));
      }
      const registration = venue.deadlines.find((item) => item.kind === "registration" && item.cycle === deadline.cycle && item.date <= deadline.date);
      if (registration && state.status === "upcoming") {
        const text = cutoff(registration, false) <= now ? "Registration closed" : "Registration";
        date.append(el("p", "submission-meta", `${text} · ${displayDeadline(registration)}`));
      }
    }
  } else if (state.status === "journal") {
    date.append(el("p", "deadline-label", "Manuscript submissions"),
      el("p", "deadline-state", "See journal guidelines"));
  } else {
    date.append(el("p", "deadline-label", "Paper deadline"));
    date.append(el("p", "deadline-state", state.status === "closed" ? "Edition concluded" :
      venue.url ? "Date to be confirmed" : "See proceedings"));
    if (venue.url && state.status !== "closed") date.append(el("p", "deadline-date", venue.discovery === "unavailable" ? "Official site could not be read" : "Check the official website for updates"));
  }
  if (venue.pageLimit) {
    const { pages, note, source } = venue.pageLimit;
    const limit = el("p", "submission-meta", `Page limit · ${pages} ${pages === 1 ? "page" : "pages"}`);
    if (note) limit.append(` (${note})`);
    limit.append(" · ", link("Guidelines ↗", source));
    date.append(limit);
  }
  main.append(intro, date);

  const extra = el("div", "venue-extra");
  const papers = details("Latest group publications", "publication-details");
  if (state.latest.size) {
    const authors = catalog.researchers.map(({ id }) => id).filter((id) => state.latest.has(id));
    papers.summary.append(authorTags(authors));
    const list = el("ol");
    for (const author of authors) {
      const paper = state.latest.get(author);
      const row = el("li");
      const meta = el("div", "paper-meta");
      meta.append(authorTags([author]), el("span", "", paper.year));
      row.append(meta, link(paper.title, paper.url));
      list.append(row);
    }
    papers.content.append(list);
  } else {
    papers.content.append(el("p", "", "No group publications found in the indexed sources for this venue."));
  }
  extra.append(papers.element);

  if (venue.deadlines.length) {
    const dates = details("Submission dates and sources", "date-details");
    const list = el("ol");
    for (const item of venue.deadlines) {
      const row = el("li");
      const kind = deadlineLabels[item.kind];
      row.append(el("strong", "", [item.cycle, kind].filter(Boolean).join(" · ")));
      row.append(el("p", "", displayDeadline(item)));
      if (item.tentative) row.append(el("span", "pill tentative", "Tentative"), " ");
      if (item.source) row.append(link(item.origin === "sec-deadlines" ? "Security Deadlines source ↗" : "Official source ↗", item.source));
      if (item !== deadline) addCalendarActions(row, venue, item, now);
      list.append(row);
    }
    dates.content.append(list);
    extra.append(dates.element);
  }
  article.append(main, extra);
  return article;
}

function renderList() {
  const now = Date.now();
  const terms = elements.search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const region = elements.location.value;
  const rank = elements.rank.value;
  const openDetails = new Set([...elements.venueList.querySelectorAll("details[open]")].map((item) =>
    `${item.closest("article").dataset.venue}/${item.className}`));
  const states = catalog.venues.map((venue) => ({ venue, ...classify(venue, now) }));
  lastDeadlineState = states.map(({ status }) => status).join("|");
  const entries = states.filter(({ status }) => status !== "hidden")
    .map((state) => ({ ...state, latest: latestPublications(state.venue) }));
  const visible = entries.filter(({ venue, latest, status }) => {
    const searchable = [venue.name, venue.short, venue.location, venue.edition, ...(venue.aliases || []),
      ...[...latest.values()].flatMap((paper) => [paper.title, paper.year]),
      ...catalog.researchers.filter((person) => latest.has(person.id)).flatMap((person) => [person.name, ...person.aliases]),
    ].join(" ").toLowerCase();
    return (statusFilter === "all" || status === statusFilter) &&
      (!elements.area.value || [venue.area, ...(venue.relatedAreas || [])].includes(elements.area.value)) &&
      (!elements.kind.value || elements.kind.value === (venue.kind || "conference")) &&
      matchesLocation(venue.location, region) &&
      (!rank || venue.coreRank?.grade === rank) &&
      (!elements.person.value || latest.has(elements.person.value)) &&
      terms.every((term) => searchable.includes(term));
  });
  visible.sort((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
    (a.status === "upcoming" ? cutoff(a.deadline, true) - cutoff(b.deadline, true) : 0) ||
    (a.venue.short || a.venue.name).localeCompare(b.venue.short || b.venue.name));
  const cards = visible.slice(0, visibleLimit).map(({ venue, ...state }) => {
    const card = renderVenue(venue, state, now);
    for (const detail of card.querySelectorAll("details")) {
      detail.open = openDetails.has(`${venue.id}/${detail.className}`);
    }
    return card;
  });
  elements.venueList.replaceChildren(...(cards.length ? cards : [el("p", "empty", "No venues match these filters.")]));
  elements.results.textContent = visible.length > cards.length
    ? `Showing ${cards.length} of ${visible.length} matches`
    : `${visible.length} of ${entries.length} venues`;
  elements.more.hidden = cards.length >= visible.length;
  $("#upcoming-count").textContent = entries.filter((entry) => entry.status === "upcoming" && !entry.deadline.tentative).length;
}

function resetList() {
  visibleLimit = pageSize;
  renderList();
}

function addOptions(target, items) {
  for (const [value, label] of items) target.add(new Option(label, value));
}

function initialize(config) {
  catalog = config;
  repository = /^[A-Za-z\d-]+\/[A-Za-z\d_.-]+$/.test(config.repository || "") ? config.repository : null;
  if (repository) {
    $("#repository-link").href = `https://github.com/${repository}`;
    $("#repository-link").hidden = false;
  }
  const areas = catalog.areas.map((area) => [area.id, area.label]);
  addOptions(elements.area, areas);
  addOptions(elements.form.elements.area, areas);
  addOptions(elements.form.elements.kind, Object.entries(kinds));
  addOptions(elements.person, catalog.researchers.map((person) => [person.id, person.name]));
  const papers = catalog.venues.flatMap((venue) => venue.publications);
  $("#tracked-count").textContent = catalog.venues.length;
  $("#paper-count").textContent = papers.length;
  const lastChecked = catalog.checkedAt || catalog.updatedAt;
  $("#updated").textContent = lastChecked ? `Last checked ${dateLabel(lastChecked)} · Weekly refresh` : "Shared venue catalog";
  for (const person of catalog.researchers) {
    const card = el("article", "researcher-card");
    const initials = person.name.split(" ").map((part) => part[0]).join("");
    card.append(el("span", `group-chip group-chip-${person.id}`, initials), el("h3", "", `Dr. ${person.name}`),
      link("Google Scholar ↗", person.scholar));
    elements.researchers.append(card);
  }
  for (const selector of [elements.area, elements.kind, elements.location, elements.rank, elements.person]) {
    selector.addEventListener("change", resetList);
  }
  elements.zone.addEventListener("change", renderList);
  elements.search.addEventListener("input", resetList);
  elements.more.addEventListener("click", () => {
    const firstNew = visibleLimit;
    visibleLimit += pageSize;
    renderList();
    const heading = elements.venueList.children[firstNew]?.querySelector("h3");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  });
  $("#statuses").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    statusFilter = button.dataset.status;
    for (const item of event.currentTarget.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item === button));
    resetList();
  });
  renderList();
  setInterval(() => {
    const now = Date.now();
    const deadlineState = catalog.venues.map((venue) => classify(venue, now).status).join("|");
    const timers = [...document.querySelectorAll("[data-at]")];
    const calendarActions = [...document.querySelectorAll("[data-calendar-until]")];
    if (deadlineState !== lastDeadlineState || timers.some((timer) => Date.parse(timer.dataset.at) <= now)
        || calendarActions.some((action) => Number(action.dataset.calendarUntil) <= now)) {
      renderList();
    } else {
      for (const timer of timers) timer.textContent = countdown(timer.dataset.at, now);
    }
  }, 15000);
}

$(".add-venue").addEventListener("click", () => {
  elements.formHelp.textContent = repository
    ? "Sign in on GitHub and click Create to submit to the shared catalog. Repository collaborators with write access can add venues."
    : "GitHub submission becomes available when this tracker is deployed from its connected repository.";
  elements.formError.hidden = true;
  elements.dialog.showModal();
});
for (const button of elements.dialog.querySelectorAll(".close, .cancel")) {
  button.addEventListener("click", () => elements.dialog.close());
}
elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(elements.form);
  const name = data.get("name").trim();
  const url = officialURL(data.get("url").trim());
  const short = data.get("short").trim();
  const area = data.get("area");
  const kind = data.get("kind");
  let error;
  if (!repository) error = "A GitHub repository is required to save this venue.";
  else if (!name) error = "Enter the venue’s name.";
  else if (!url || url.port || !url.hostname.includes(".")) error = "Enter a public HTTP or HTTPS venue website.";
  if (error) {
    elements.formError.textContent = error;
    elements.formError.hidden = false;
    return;
  }
  const destination = new URL(`https://github.com/${repository}/issues/new`);
  destination.searchParams.set("title", `Add venue: ${name}`);
  destination.searchParams.set("body", `Venue Watch submission v1\n\n\`\`\`json\n${JSON.stringify({ name, url: url.href, short, area, kind }, null, 2)}\n\`\`\``);
  location.assign(destination.href);
});

fetch("./data/catalog.json", { cache: "no-cache" }).then((response) => {
  if (!response.ok) throw new Error(`Catalog returned ${response.status}`);
  return response.json();
}).then(initialize).catch((error) => {
  console.error(error);
  $("#updated").textContent = "Catalog unavailable";
  elements.venueList.replaceChildren(el("p", "empty", "The venue catalog could not be loaded. Refresh to try again."));
});
