const $ = (selector) => document.querySelector(selector);
const elements = {
  venueList: $("#venue-list"), researchers: $("#researcher-list"), search: $("#search"),
  area: $("#area"), kind: $("#kind"), person: $("#person"), zone: $("#timezone"), results: $("#results"),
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

function cutoff(deadline, upcoming) {
  if (deadline.at) return Date.parse(deadline.at);
  return upcoming ? Date.parse(deadline.date) : Date.parse(deadline.date) + dayMs * 1.5;
}

function classify(venue, now) {
  const papers = venue.deadlines.filter((item) => item.kind === "paper");
  const next = papers.find((item) => cutoff(item, true) > now);
  if (next) return { status: "upcoming", deadline: next };
  const mostRecent = papers.at(-1);
  if (mostRecent && cutoff(mostRecent, false) <= now) return { status: "closed", deadline: mostRecent };
  if (!mostRecent && venue.kind === "journal") return { status: "journal" };
  if (venue.archived) return { status: "closed" };
  if (!mostRecent && venue.end && Date.parse(venue.end) + dayMs * 1.5 <= now) return { status: "closed" };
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

function renderVenue(venue, state, now) {
  const article = el("article", "venue-card");
  article.dataset.venue = venue.id;
  const main = el("div", "venue-main");
  const intro = el("div");
  const badges = el("div", "venue-top");
  const area = catalog.areas.find((item) => item.id === venue.area);
  badges.append(el("span", "pill kind", kinds[venue.kind || "conference"]),
    el("span", "pill area", area?.label || venue.area));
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
    date.append(el("p", "deadline-label", deadline.cycle ? `${deadline.cycle} · Paper deadline` : "Paper deadline"));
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
    const registration = venue.deadlines.find((item) => item.kind === "registration" && item.cycle === deadline.cycle && item.date <= deadline.date);
    if (registration && state.status === "upcoming") {
      const text = cutoff(registration, false) <= now ? "Registration closed" : "Registration";
      date.append(el("p", "registration", `${text} · ${displayDeadline(registration)}`));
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
  main.append(intro, date);

  const extra = el("div", "venue-extra");
  const papers = details("Group publications", "publication-details");
  if (venue.publications.length) {
    papers.summary.append(el("span", "group-chip", venue.publications.length));
    papers.summary.append(authorTags([...new Set(venue.publications.flatMap((paper) => paper.people))]));
    const list = el("ol");
    for (const paper of venue.publications) {
      const row = el("li");
      const meta = el("div", "paper-meta");
      meta.append(el("span", "", [paper.year, paper.track].filter(Boolean).join(" · ")), authorTags(paper.people));
      if (paper.scholar) meta.append(el("span", "pill area", "Scholar verified"));
      row.append(link(paper.title, paper.url), meta);
      list.append(row);
    }
    papers.content.append(list);
  } else {
    papers.content.append(el("p", "", "No group publications found in the indexed sources for this venue."));
  }
  extra.append(papers.element);

  if (venue.deadlines.length > 1 || deadline?.source) {
    const dates = details("Submission dates and sources", "date-details");
    const list = el("ol");
    for (const item of venue.deadlines) {
      const row = el("li");
      const kind = item.kind === "paper" ? "Paper deadline" : "Registration";
      row.append(el("strong", "", [item.cycle, kind].filter(Boolean).join(" · ")));
      row.append(el("p", "", displayDeadline(item)));
      if (item.tentative) row.append(el("span", "pill tentative", "Tentative"), " ");
      if (item.source) row.append(link(item.origin === "sec-deadlines" ? "Security Deadlines source ↗" : "Official source ↗", item.source));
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
  const openDetails = new Set([...elements.venueList.querySelectorAll("details[open]")].map((item) =>
    `${item.closest("article").dataset.venue}/${item.className}`));
  const entries = catalog.venues.map((venue) => ({ venue, ...classify(venue, now) }));
  lastDeadlineState = entries.map(({ status }) => status).join("|");
  const visible = entries.filter(({ venue, status }) => {
    const people = venue.publications.flatMap((paper) => paper.people);
    const searchable = [venue.name, venue.short, venue.location, venue.edition, ...(venue.aliases || []),
      ...venue.publications.map((paper) => paper.title),
      ...catalog.researchers.filter((person) => people.includes(person.id)).flatMap((person) => [person.name, ...person.aliases]),
    ].join(" ").toLowerCase();
    return (statusFilter === "all" || status === statusFilter) &&
      (!elements.area.value || [venue.area, ...(venue.relatedAreas || [])].includes(elements.area.value)) &&
      (!elements.kind.value || elements.kind.value === (venue.kind || "conference")) &&
      (!elements.person.value || people.includes(elements.person.value)) &&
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
    : `${visible.length} of ${catalog.venues.length} venues`;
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

function initializeScholar(data) {
  const panel = $("#scholar-list");
  const person = $("#scholar-person");
  const search = $("#scholar-search");
  const list = $("#scholar-entries");
  const more = $("#scholar-more");
  const pageSize = 20;
  let limit = pageSize;
  const venues = new Map(catalog.venues.map((venue) => [venue.id, venue.name]));

  function render() {
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const bibliography = data.researchers[person.value] || [];
    const matches = bibliography.filter((entry) => {
      const text = [entry.title, entry.year, entry.venue, venues.get(entry.venueId)].join(" ").toLowerCase();
      return terms.every((term) => text.includes(term));
    });
    const rows = matches.slice(0, limit).map((entry) => {
      const row = el("li");
      row.append(link(entry.title, entry.url));
      const label = [entry.year, venues.get(entry.venueId) || entry.venue].filter(Boolean).join(" · ");
      if (label) row.append(el("p", "", label));
      if (entry.authorship) {
        const note = entry.authorship === "uncredited" ? "Profile listing without author credit" : "Authorship unverified";
        row.append(el("span", "pill tentative", note));
      }
      return row;
    });
    list.replaceChildren(...rows);
    $("#scholar-results").textContent = matches.length
      ? `Showing ${rows.length} of ${matches.length} listings`
      : "No listings match this search.";
    more.hidden = rows.length >= matches.length;
  }

  function reset() {
    limit = pageSize;
    render();
  }

  const researchers = catalog.researchers.filter((item) => data.researchers[item.id]?.length);
  addOptions(person, researchers.map((item) => [item.id, item.name]));
  $("#scholar-date").textContent = `Profile snapshot from ${dateLabel(data.reviewedOn)}`;
  person.addEventListener("change", reset);
  search.addEventListener("input", reset);
  more.addEventListener("click", () => {
    const firstNew = limit;
    limit += pageSize;
    render();
    list.children[firstNew]?.querySelector("a")?.focus();
  });
  for (const account of researchers) {
    const actions = elements.researchers.querySelector(`[data-researcher="${account.id}"] .researcher-actions`);
    const button = el("button", "", `Browse ${data.researchers[account.id].length} Scholar listings`);
    button.type = "button";
    button.addEventListener("click", () => {
      person.value = account.id;
      search.value = "";
      panel.hidden = false;
      reset();
      person.focus();
      panel.scrollIntoView({ block: "nearest" });
    });
    actions.append(button);
  }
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
    card.dataset.researcher = person.id;
    const initials = person.name.split(" ").map((part) => part[0]).join("");
    const count = papers.filter((paper) => paper.people.includes(person.id)).length;
    const actions = el("div", "researcher-actions");
    actions.append(link("Google Scholar ↗", person.scholar));
    card.append(el("span", `group-chip group-chip-${person.id}`, initials), el("h3", "", `Dr. ${person.name}`),
      el("p", "", `${count} ${count === 1 ? "publication" : "publications"} in tracked venues`),
      actions);
    elements.researchers.append(card);
  }
  fetch("./data/scholar-publications.json").then((response) => {
    if (!response.ok) throw new Error(`Scholar snapshot returned ${response.status}`);
    return response.json();
  }).then(initializeScholar).catch((error) => console.error(error));
  for (const selector of [elements.area, elements.kind, elements.person]) selector.addEventListener("change", resetList);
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
    if (deadlineState !== lastDeadlineState || [...document.querySelectorAll("[data-at]")].some((timer) => Date.parse(timer.dataset.at) <= now)) {
      renderList();
    } else {
      for (const timer of document.querySelectorAll("[data-at]")) timer.textContent = countdown(timer.dataset.at, now);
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

fetch("./data/catalog.json").then((response) => {
  if (!response.ok) throw new Error(`Catalog returned ${response.status}`);
  return response.json();
}).then(initialize).catch((error) => {
  console.error(error);
  $("#updated").textContent = "Catalog unavailable";
  elements.venueList.replaceChildren(el("p", "empty", "The venue catalog could not be loaded. Refresh to try again."));
});
