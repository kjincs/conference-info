"""Maintain the shared conference catalog and acknowledge GitHub submissions."""

import argparse
import concurrent.futures
import http.client
import json
import os
import re
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timezone
from html.entities import html5
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree

from security_catalog import CORE_RANKS, sync_security
from sources import Page, clean, discover, fetch, web_url

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "site/data/catalog.json"
SCHOLAR = ROOT / "site/data/scholar-publications.json"
PROFILES = ROOT / "scripts/profiles.json"
ACKNOWLEDGMENTS = ROOT / ".conference-submissions.json"
PREFIXES = ("Add venue: ", "Add conference: ")
MARKER = "Venue Watch submission v1"
KINDS = {"conference", "workshop", "journal"}
FETCH_ERRORS = (ValueError, OSError, http.client.HTTPException, ElementTree.ParseError, LookupError)


def normalized(text):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    text = text.replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def venue_name(text):
    return clean(re.sub(r"\b(?:19|20)\d{2}\b", "", normalized(text)))


def parse_submission(issue, areas):
    body = issue.get("body") or ""
    match = re.fullmatch(r"Venue Watch submission v1\s+```json\s*(.*?)\s*```\s*", body, re.S)
    if not match or len(body) > 3000:
        raise ValueError("Open the Add venue form and submit the generated GitHub issue.")
    try:
        data = json.loads(match[1])
    except json.JSONDecodeError:
        raise ValueError("The venue submission could not be read.") from None
    if not isinstance(data, dict):
        raise ValueError("The venue submission could not be read.")
    name, short, area = (data.get(key, "") for key in ("name", "short", "area"))
    if not isinstance(name, str) or not 1 <= len(clean(name)) <= 120 or not normalized(name):
        raise ValueError("Enter a venue name of 1–120 characters.")
    if not isinstance(short, str) or len(clean(short)) > 40:
        raise ValueError("Use an abbreviation of at most 40 characters.")
    if area == "smart-grid":  # Accept GitHub issues created before the areas were merged.
        area = "power-systems"
    if not isinstance(area, str) or area not in areas:
        raise ValueError("Select a configured research area.")
    kind = data.get("kind", "conference")
    if not isinstance(kind, str) or kind not in KINDS:
        raise ValueError("Select Conference, Workshop, or Journal.")
    url = web_url(data.get("url"))
    name, short = clean(name), clean(short)
    return {"id": f"issue-{issue['number']}", "name": name, "short": short,
            "area": area, "kind": kind, "url": url, "deadlines": [], "publications": [], "discovery": "pending"}


def github(path, method="GET", payload=None):
    repo = os.environ["GITHUB_REPOSITORY"]
    request = urllib.request.Request(
        "https://api.github.com/repos/" + repo + path,
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Accept": "application/vnd.github+json", "Authorization": "Bearer " + os.environ["GH_TOKEN"],
                 "Content-Type": "application/json", "X-GitHub-Api-Version": "2022-11-28"},
        method=method,
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def submissions(catalog):
    areas = {area["id"] for area in catalog["areas"]}
    acknowledgments = {}
    permissions = {}
    page = 1
    while True:
        issues = github(f"/issues?state=open&per_page=100&page={page}")
        for issue in issues:
            if ("pull_request" in issue or not issue["title"].startswith(PREFIXES)
                    or not (issue.get("body") or "").startswith(MARKER)):
                continue
            login = issue["user"]["login"]
            if login not in permissions:
                try:
                    permissions[login] = github(f"/collaborators/{quote(login, safe='')}/permission")["permission"]
                except urllib.error.HTTPError as exc:
                    if exc.code != 404:
                        raise
                    permissions[login] = "none"
            if permissions[login] not in {"admin", "maintain", "write"}:
                continue
            number = str(issue["number"])
            try:
                venue = parse_submission(issue, areas)
            except ValueError as exc:
                acknowledgments[number] = str(exc)
                continue
            old = next((item for item in catalog["venues"] if item["id"] == venue["id"]), None)
            if old:
                acknowledgments[number] = "This venue is already saved in Venue Watch."
                continue
            duplicate = next((item for item in catalog["venues"]
                              if item.get("kind", "conference") == venue["kind"] and (
                                  venue_name(venue["name"]) in {venue_name(name) for name in
                                      [item["name"], item.get("short", ""), *item.get("aliases", [])]}
                                  or item.get("url", "").rstrip("/") == venue["url"].rstrip("/"))), None)
            if duplicate:
                acknowledgments[number] = "A matching venue is already tracked. Open a repository issue to request an update."
                continue
            catalog["venues"].append(venue)
            acknowledgments[number] = "Saved in the shared Venue Watch catalog."
        if len(issues) < 100:
            return acknowledgments
        page += 1


def acknowledge():
    for number, message in json.loads(ACKNOWLEDGMENTS.read_text()).items():
        # An earlier attempt might have posted the comment before closing the issue.
        marker = "<!-- venue-watch-processed -->"
        comments = github(f"/issues/{number}/comments?per_page=100")
        if not any(marker in comment["body"] and comment["user"]["login"] == "github-actions[bot]"
                   for comment in comments):
            github(f"/issues/{number}/comments", "POST", {"body": f"{message}\n\n{marker}"})
        github(f"/issues/{number}", "PATCH", {"state": "closed"})


def dblp_works(url, author):
    _, xml = fetch(url, ("application/xml", "text/xml"))
    if not xml.lstrip().startswith("<?xml") or "<!ENTITY" in xml:
        raise ValueError("Unrecognized DBLP bibliography")
    def entity(match):
        name = match[1]
        value = html5.get(name + ";")
        if name in {"amp", "lt", "gt", "apos", "quot"} or not value:
            return match[0]
        return "".join(f"&#{ord(character)};" for character in value)

    root = ElementTree.fromstring(re.sub(r"&([A-Za-z][A-Za-z0-9]*);", entity, xml))
    if root.tag != "dblpperson" or not any(normalized(name) == normalized(root.get("name", "")) for name in author):
        raise ValueError("DBLP author identity did not match")
    for entry in root.findall("r/*"):
        key = entry.get("key", "")
        if entry.tag not in {"inproceedings", "article"} or not key.startswith(("conf/", "journals/")):
            continue
        title = entry.find("title")
        year = entry.findtext("year", "")
        if title is None or not re.fullmatch(r"20\d{2}|19\d{2}", year):
            continue
        yield {"title": clean("".join(title.itertext())), "year": int(year),
               "url": "https://dblp.org/rec/" + key, "series": "/".join(key.split("/")[:2]),
               "venue": entry.findtext("booktitle") or entry.findtext("journal") or "",
               "track": "Publication"}


def bibliography_venue(venue_details, year):
    label = re.sub(r"^\s*20\d{2}\s+", "", venue_details).strip()
    if year.start():
        label = clean(venue_details[:year.start()].rstrip(" ,("))
    label = re.split(r",\s*(?:vol\.|volume|no\.|issue|pp\.|"
                     r"January|February|March|April|May|June|July|August|September|October|November|December)\b", label,
                     maxsplit=1, flags=re.I)[0]
    series = [label.strip(" ,")]
    acronym = re.search(r"\(([A-Z][A-Za-z0-9&/-]{1,22})\)\s*[,.;]?\s*$", label)
    if acronym:
        series.extend([label[:acronym.start()].strip(), acronym[1]])
    return series


def shahriar_works(page, url):
    for i, row in enumerate(page.rows):
        if i < 2 or not row.startswith("In "):
            continue
        year = re.search(r",\s*(20\d{2}|19\d{2})\s*$", row)
        if not year or not re.search(r"\b(?:conference|symposium|workshop)\b", row, re.I):
            continue
        title = page.rows[i - 2]
        if not title or len(title) > 350:
            continue
        venues = bibliography_venue(row[3:], re.search(r",\s*(20\d{2}|19\d{2})\s*$", row[3:]))
        name = re.search(r",\s*([A-Za-z0-9-]+)\s+20\d{2},\s+20\d{2}$", row)
        if name:
            venues.append(name[1])
        yield {"title": clean(title), "year": int(year[1]), "url": url, "series": "",
               "venue": venues, "track": "Researcher bibliography"}


def lab_works(url, names, source_type):
    _, html = fetch(url, ("text/html", "application/xhtml+xml"))
    page = Page(html)
    if source_type == "shahriar":
        yield from shahriar_works(page, url)
        return
    for row in page.rows:
        if source_type == "haic":
            match = re.match(r'^(.+?),\s*[“"](.+?)[”"]\s*,?\s*(.+)$', row)
        else:
            match = re.match(r"^(.+?)\. (.+?)\. (.+)$", row)
        if not match:
            continue
        authors, title, venue_details = match.groups()
        names_text = f" {normalized(authors)} "
        if not any(f" {normalized(name)} " in names_text for name in names):
            continue
        year = re.search(r"\b(20\d{2}|19\d{2})\b", venue_details)
        if not year:
            continue
        event = bool(re.search(r"\b(?:conference|symposium|workshop|PETS)\b", venue_details, re.I))
        journal = bool(re.search(r"\b(?:transactions|journal|magazine|Applied Energy)\b", venue_details, re.I))
        if not event and not journal:
            continue
        yield {"title": clean(title).rstrip(","), "year": int(year[0]), "url": url, "series": "",
               "venue": bibliography_venue(venue_details, year), "track": "Lab bibliography",
               "journal": journal and not event}


def get_author_data(researcher, profiles):
    works = []
    for profile in profiles.get(researcher["id"], []):
        try:
            names = [researcher["name"], *researcher["aliases"]]
            if profile["type"] == "dblp":
                works.extend(dblp_works(profile["url"], names))
            else:
                works.extend(lab_works(profile["url"], names, profile["type"]))
        except FETCH_ERRORS as exc:
            print(f"Bibliography unavailable for {researcher['id']}: {type(exc).__name__}: {exc}")
    return works


def work_matches(work, venue, ambiguous_names):
    if work.get("venueId"):
        return work["venueId"] == venue["id"]
    series = venue.get("series", [])
    if work["series"]:
        if series:
            return work["series"] in series
        if work["series"].startswith("journals/") != (venue.get("kind") == "journal"):
            return False
    elif "journal" in work and work["journal"] != (venue.get("kind") == "journal"):
        return False
    titles = [work["venue"]] if isinstance(work["venue"], str) else work["venue"]
    names = venue_names(venue) - ambiguous_names
    return any(venue_name(title) in names for title in titles)


def venue_names(venue):
    return {venue_name(name) for name in [venue["name"], venue.get("short", ""), *venue.get("aliases", [])]} - {""}


def title_key(title):
    return normalized(title).replace(" ", "")


def match_publications(catalog, venues, author_works):
    snapshot = json.loads(SCHOLAR.read_text(encoding="utf-8"))
    venue_names_seen = set()
    ambiguous_names = set()
    for venue in catalog["venues"]:
        names = venue_names(venue)
        ambiguous_names.update(names & venue_names_seen)
        venue_names_seen.update(names)
    aliases = {}
    placements = {}
    for person, records in snapshot["researchers"].items():
        for record in records:
            venue_id = record.get("venueId")
            if not venue_id or record.get("authorship"):
                continue
            title = title_key(record["title"])
            for alias in record.get("alternateTitles", []):
                aliases[title_key(alias)] = title
            placements.setdefault((person, title, record["year"]), set()).add(venue_id)
            kind = "Poster" if re.search(r"\bposter\s*$", record["title"], re.I) else "Publication"
            author_works.setdefault(person, []).append({
                **record, "track": kind, "scholar": True, "series": "",
            })
    for venue in venues:
        update_papers(venue, author_works, ambiguous_names, aliases, placements)


def update_papers(venue, author_works, ambiguous_names, aliases, placements):
    def key(record):
        title = title_key(record["title"])
        return aliases.get(title, title), record["year"]

    def belongs(author, identity):
        recorded_venues = placements.get((author, *identity))
        return recorded_venues is None or venue["id"] in recorded_venues

    known = {}
    for paper in venue["publications"]:
        identity = key(paper)
        people = [author for author in paper["people"] if belongs(author, identity)]
        if people:
            if identity in known:
                known[identity]["people"] = list(dict.fromkeys([*known[identity]["people"], *people]))
            else:
                known[identity] = {**paper, "people": people}

    for author, works in author_works.items():
        for work in works:
            if not work["title"] or not work_matches(work, venue, ambiguous_names):
                continue
            identity = key(work)
            if not belongs(author, identity):
                continue
            if identity in known:
                entry = known[identity]
                if author not in entry["people"]:
                    entry["people"].append(author)
                if work.get("scholar"):
                    entry["scholar"] = True
                    if not work["url"].startswith("https://scholar.google.com/"):
                        entry["url"] = work["url"]
                continue
            known[identity] = {"title": work["title"], "year": work["year"], "url": work["url"],
                               "track": work["track"], "people": [author]}
            if work.get("scholar"):
                known[identity]["scholar"] = True
    venue["publications"] = sorted(known.values(), key=lambda paper: (-paper["year"], paper["title"]))


def refresh(catalog, venues):
    if not venues:
        return
    profiles = json.loads(PROFILES.read_text())
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        dates = [pool.submit(discover, venue) for venue in venues if venue.get("url")
                 and not venue.get("referenceOwned") and not venue.get("archived")
                 and venue.get("kind") != "journal"]
        works = {person["id"]: pool.submit(get_author_data, person, profiles) for person in catalog["researchers"]}
        for future in dates:
            future.result()
        author_works = {author: future.result() for author, future in works.items()}
    match_publications(catalog, venues, author_works)


def write_json(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("refresh", "acknowledge", "check", "publications"))
    args = parser.parse_args()
    if args.mode == "acknowledge":
        acknowledge()
        return
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    if args.mode == "check":
        validate(catalog)
        return
    if args.mode == "publications":
        match_publications(catalog, catalog["venues"], {})
        validate(catalog)
        write_json(CATALOG, catalog)
        return
    previous = json.dumps(catalog, sort_keys=True)
    issue_event = os.environ.get("GITHUB_EVENT_NAME") == "issues"
    if not issue_event:
        try:
            count = sync_security(catalog)
            print(f"Checked {count} venues in Security Deadlines.")
            catalog["checkedAt"] = datetime.now(timezone.utc).date().isoformat()
        except FETCH_ERRORS as exc:
            print(f"Security Deadlines refresh unavailable. Keeping the last imported catalog. {exc}")
    existing_ids = {venue["id"] for venue in catalog["venues"]}
    repository = os.environ.get("GITHUB_REPOSITORY")
    if repository:
        catalog["repository"] = repository
        write_json(ACKNOWLEDGMENTS, submissions(catalog))
    venues = [venue for venue in catalog["venues"] if not issue_event or venue["id"] not in existing_ids]
    refresh(catalog, venues)
    validate(catalog)
    if json.dumps(catalog, sort_keys=True) != previous:
        catalog["updatedAt"] = datetime.now(timezone.utc).date().isoformat()
        write_json(CATALOG, catalog)


def validate(catalog):
    areas = {area["id"] for area in catalog["areas"]}
    researchers = {person["id"] for person in catalog["researchers"]}
    ids = set()
    for venue in catalog["venues"]:
        assert venue["id"] not in ids and venue["area"] in areas, venue["id"]
        assert set(venue.get("relatedAreas", [])) <= areas, venue["id"]
        assert venue.get("kind", "conference") in KINDS, venue["id"]
        ids.add(venue["id"])
        assert venue.get("url") or venue.get("bibliography"), venue["id"]
        for field in ("url", "cfp", "bibliography"):
            if venue.get(field):
                web_url(venue[field])
        if "coreRank" in venue:
            rank = venue["coreRank"]
            assert venue.get("kind", "conference") == "conference", venue["id"]
            assert rank["grade"] in CORE_RANKS.values(), venue["id"]
            web_url(rank["source"])
        for deadline in venue["deadlines"]:
            assert deadline["kind"] in {"abstract", "paper", "registration"}, deadline
            datetime.fromisoformat(deadline["date"])
            if deadline.get("at"):
                assert datetime.fromisoformat(deadline["at"]).utcoffset() is not None, deadline
            web_url(deadline["source"])
        if "pageLimit" in venue:
            limit = venue["pageLimit"]
            assert type(limit["pages"]) is int and limit["pages"] > 0, limit
            assert isinstance(limit.get("note", ""), str), limit
            web_url(limit["source"])
        for paper in venue["publications"]:
            assert paper["people"] and set(paper["people"]) <= researchers, paper["title"]
            web_url(paper["url"])
    snapshot = json.loads(SCHOLAR.read_text(encoding="utf-8"))
    datetime.fromisoformat(snapshot["reviewedOn"])
    for researcher, records in snapshot["researchers"].items():
        assert researcher in researchers, researcher
        for record in records:
            assert record["title"], record
            web_url(record["url"])
            if record.get("venueId"):
                assert record["venueId"] in ids and record.get("year") and not record.get("authorship"), record["title"]


if __name__ == "__main__":
    main()
