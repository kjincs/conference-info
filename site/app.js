const $ = (selector) => document.querySelector(selector);
const elements = {
  venueList: $("#venue-list"), researchers: $("#researcher-list"), search: $("#search"),
  area: $("#area"), person: $("#person"), zone: $("#timezone"), results: $("#results"),
  dialog: $("#submission"), form: $("#submission-form"), formHelp: $("#submission-help"),
  formError: $("#form-error"),
};
let catalog;
let repository;
let statusFilter = "all";
let lastDeadlineState;
const labels = { upcoming: "Upcoming", unannounced: "Awaiting dates", closed: "Closed" };
const statuses = Object.keys(labels);
const dayMs = 86400000;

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
  badges.append(el("span", "pill area", area?.label || venue.area), el("span", `pill ${state.status}`, labels[state.status]));
  const official = el("div", "venue-links");
  official.append(link("Official website ↗", venue.url));
  if (venue.cfp && venue.cfp !== venue.url) official.append(link("Call for papers ↗", venue.cfp));
  intro.append(badges, el("h3", "", [venue.short || venue.name, venue.edition].filter(Boolean).join(" ")));
  if (venue.short && venue.short !== venue.name) intro.append(el("p", "full-name", venue.name));
  const event = el("p", "event-meta");
  for (const value of [displayEvent(venue), venue.location].filter(Boolean)) event.append(el("span", "", value));
  if (event.childElementCount) intro.append(event);
  intro.append(official);

  const date = el("div", "deadline-card");
  const deadline = state.deadline;
  if (deadline) {
    date.append(el("p", "deadline-label", deadline.cycle ? `${deadline.cycle} · Paper deadline` : "Paper deadline"));
    if (state.status === "upcoming" && deadline.at) {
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
  } else {
    date.append(el("p", "deadline-label", "Paper deadline"));
    date.append(el("p", "deadline-state", state.status === "closed" ? "Edition concluded" : "Date to be confirmed"));
    if (state.status !== "closed") date.append(el("p", "deadline-date", venue.discovery === "unavailable" ? "Official site could not be read" : "Check the official website for updates"));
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
      if (item.source) row.append(link("Official source ↗", item.source));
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
    const searchable = [venue.name, venue.short, venue.location, venue.edition,
      ...venue.publications.map((paper) => paper.title),
      ...catalog.researchers.filter((person) => people.includes(person.id)).flatMap((person) => [person.name, ...person.aliases]),
    ].join(" ").toLowerCase();
    return (statusFilter === "all" || status === statusFilter) &&
      (!elements.area.value || elements.area.value === venue.area) &&
      (!elements.person.value || people.includes(elements.person.value)) &&
      terms.every((term) => searchable.includes(term));
  });
  visible.sort((a, b) => statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
    (a.status === "upcoming" ? cutoff(a.deadline, true) - cutoff(b.deadline, true) : 0) ||
    (a.venue.short || a.venue.name).localeCompare(b.venue.short || b.venue.name));
  const cards = visible.map(({ venue, ...state }) => {
    const card = renderVenue(venue, state, now);
    for (const detail of card.querySelectorAll("details")) {
      detail.open = openDetails.has(`${venue.id}/${detail.className}`);
    }
    return card;
  });
  elements.venueList.replaceChildren(...(cards.length ? cards : [el("p", "empty", "No conferences match these filters.")]));
  elements.results.textContent = `${visible.length} of ${catalog.venues.length} venues`;
  $("#upcoming-count").textContent = entries.filter((entry) => entry.status === "upcoming").length;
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
  addOptions(elements.person, catalog.researchers.map((person) => [person.id, person.name]));
  const papers = catalog.venues.flatMap((venue) => venue.publications);
  $("#tracked-count").textContent = catalog.venues.length;
  $("#paper-count").textContent = papers.length;
  $("#updated").textContent = catalog.updatedAt ? `Catalog updated ${dateLabel(catalog.updatedAt)}` : "Shared conference catalog";
  for (const person of catalog.researchers) {
    const card = el("article", "researcher-card");
    const initials = person.name.split(" ").map((part) => part[0]).join("");
    const count = papers.filter((paper) => paper.people.includes(person.id)).length;
    card.append(el("span", `group-chip group-chip-${person.id}`, initials), el("h3", "", `Dr. ${person.name}`),
      el("p", "", `${count} ${count === 1 ? "publication" : "publications"} in tracked venues`),
      link("Google Scholar ↗", person.scholar));
    elements.researchers.append(card);
  }
  for (const selector of [elements.area, elements.person, elements.zone]) selector.addEventListener("change", renderList);
  elements.search.addEventListener("input", renderList);
  $("#statuses").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    statusFilter = button.dataset.status;
    for (const item of event.currentTarget.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item === button));
    renderList();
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
  let error;
  if (!repository) error = "A GitHub repository is required to save this conference.";
  else if (!name) error = "Enter the conference’s name.";
  else if (!url || url.port || !url.hostname.includes(".")) error = "Enter a public HTTP or HTTPS conference website.";
  if (error) {
    elements.formError.textContent = error;
    elements.formError.hidden = false;
    return;
  }
  const destination = new URL(`https://github.com/${repository}/issues/new`);
  destination.searchParams.set("title", `Add conference: ${name}`);
  destination.searchParams.set("body", `Venue Watch submission v1\n\n\`\`\`json\n${JSON.stringify({ name, url: url.href, short, area }, null, 2)}\n\`\`\``);
  location.assign(destination.href);
});

fetch("./data/catalog.json").then((response) => {
  if (!response.ok) throw new Error(`Catalog returned ${response.status}`);
  return response.json();
}).then(initialize).catch((error) => {
  console.error(error);
  $("#updated").textContent = "Catalog unavailable";
  elements.venueList.replaceChildren(el("p", "empty", "The conference catalog could not be loaded. Refresh to try again."));
});
