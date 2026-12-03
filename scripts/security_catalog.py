"""Sync the factual venue and deadline fields from Security & Privacy Conference Deadlines."""

import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sources import MONTH, clean, fetch, web_url

FEED = "https://raw.githubusercontent.com/sec-deadlines/sec-deadlines.github.io/master/_data/conferences.yml"
REFERENCE = "https://sec-deadlines.github.io/"
ORIGIN = "sec-deadlines"
CORE_RANKS = {"ASTAR": "A*", "CORE-A": "A", "CORE-B": "B", "CORE-C": "C"}
STARTER_VENUES = {
    "s-p-oakland": "ieee-sp", "ccs": "acm-ccs", "usenix-security": "usenix-security",
    "ndss": "ndss", "securecomm": "securecomm", "pets": "pets", "sais": "sais",
    "vehiclesec": "vehiclesec", "pst": "issue-1",
}
EVENT_DATE = re.compile(
    rf"^({MONTH})\.?\s+(\d{{1,2}})(?:\s*[-–—]\s*(?:({MONTH})\.?\s+)?(\d{{1,2}}))?$", re.I,
)
DEADLINE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$")


def identifier(value):
    plain = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def format_offset(delta):
    minutes = int(delta.total_seconds() // 60)
    sign = "+" if minutes >= 0 else "−"
    hours, rest = divmod(abs(minutes), 60)
    return "UTC" if not minutes else f"UTC{sign}{hours:02}:{rest:02}"


def parse_deadlines(row):
    year = row["year"]
    zone_name = row.get("timezone")
    zone = ZoneInfo(zone_name) if zone_name else timezone(-timedelta(hours=12))
    deadlines = []
    source_dates = row.get("deadline") or []
    if not isinstance(source_dates, list):
        source_dates = [source_dates]
    tentative = bool(re.search(r"\b(?:draft|tentative|estimated|projected|expected)\b",
                               str(row.get("comment", "")) + " " + str(row.get("note", "")), re.I))
    for number, raw in enumerate(source_dates, 1):
        value = str(raw).replace("%Y", str(year - 1)).replace("%y", str(year))
        if not DEADLINE_DATE.fullmatch(value):
            continue
        instant = datetime.fromisoformat(value).replace(tzinfo=zone)
        cycle = f"Cycle {number}" if len(source_dates) > 1 else ""
        item = {"kind": "paper", "cycle": cycle, "date": instant.date().isoformat(),
                "time": value[11:], "zone": "AoE" if not zone_name else format_offset(instant.utcoffset()),
                "at": instant.isoformat(), "source": REFERENCE, "origin": ORIGIN}
        if tentative:
            item["tentative"] = True
        deadlines.append(item)
    return deadlines


def conference_dates(value, year):
    match = EVENT_DATE.fullmatch(clean(str(value or "")))
    if not match:
        return {}
    first_month, first, last_month, last = match.groups()
    start_month = datetime.strptime(first_month[:3].title(), "%b").month
    end_month = datetime.strptime((last_month or first_month)[:3].title(), "%b").month
    start = date(year, start_month, int(first))
    end = date(year + (end_month < start_month), end_month, int(last or first))
    return {"start": start.isoformat(), "end": end.isoformat()} if end >= start else {}


def reference_record(row):
    short = clean(row["name"])
    name = clean(row.get("description") or short)
    tags = row.get("tags", [])
    kind = "conference" if "CONF" in tags else "journal" if "JRN" in tags else "workshop"
    series = re.search(r"/db/((?:conf|journals)/[^/]+)", row.get("dblp") or "", re.I)
    key = identifier(short)
    if key == "sac" and series:
        key = identifier(series[1])
    result = {
        "id": f"sec-{key}", "referenceKey": key, "referenceOwned": True,
        "name": name, "short": short, "kind": kind, "area": "security-privacy",
        "url": web_url(row["link"]), "edition": row["year"], "deadlines": parse_deadlines(row),
        "publications": [],
    }
    if row.get("place") and str(row["place"]).strip().lower() not in {"tbd", "tba", "-"}:
        result["location"] = clean(row["place"])
    rank = next((grade for tag, grade in CORE_RANKS.items() if tag in tags), None)
    if kind == "conference" and rank:
        result["coreRank"] = {"grade": rank, "source": REFERENCE}
    if series:
        result["series"] = [series[1]]
    result.update(conference_dates(row.get("date"), row["year"]))
    return result


def merge_deadlines(local, remote):
    local = [item for item in local if item.get("origin") != ORIGIN]
    for item in remote:
        if any(old["kind"] == item["kind"] and (old["date"] == item["date"]
               or (old["cycle"] and old["cycle"] == item["cycle"])) for old in local):
            continue
        local.append(item)
    return sorted(local, key=lambda item: (item["date"], item["kind"], item["cycle"]))


def merge_reference(catalog, rows):
    incoming = [reference_record(row) for row in rows]
    keys = [venue["referenceKey"] for venue in incoming]
    if len(keys) != len(set(keys)) or not keys:
        raise ValueError("Security Deadlines returned empty or duplicate venue identifiers.")
    existing = {venue["id"]: venue for venue in catalog["venues"]}
    indexed = {venue["referenceKey"]: venue for venue in catalog["venues"] if "referenceKey" in venue}
    title_index = {}
    for venue in catalog["venues"]:
        if "referenceKey" not in venue:
            identity = (venue.get("kind", "conference"), identifier(venue["name"]))
            title_index.setdefault(identity, []).append(venue)
    for item in incoming:
        key = item["referenceKey"]
        old = indexed.get(key) or existing.get(STARTER_VENUES.get(key))
        if old is None:
            identity = (item["kind"], identifier(item["name"]))
            matches = title_index.get(identity, [])
            if len(matches) == 1 and "referenceKey" not in matches[0]:
                old = matches[0]
        if old is None:
            catalog["venues"].append(item)
            continue
        old["referenceKey"] = key
        if item["kind"] == old.get("kind", "conference") == "conference":
            if "coreRank" in item:
                old["coreRank"] = item["coreRank"]
            elif old.get("coreRank", {}).get("source") == REFERENCE:
                old.pop("coreRank")
        if item.get("series"):
            old["series"] = list(dict.fromkeys([*old.get("series", []), *item["series"]]))
        if item["edition"] < (old.get("edition") or 0):
            continue
        if old.get("referenceOwned") or item["edition"] > (old.get("edition") or 0):
            same_edition = item["edition"] == old.get("edition")
            local_deadlines = old["deadlines"] if same_edition else []
            for field in ("edition", "url", "start", "end", "location"):
                if field in item:
                    old[field] = item[field]
                elif not same_edition or old.get("referenceOwned"):
                    old.pop(field, None)
            if not same_edition:
                old.pop("cfp", None)
                old.pop("pageLimit", None)
            old["deadlines"] = merge_deadlines(local_deadlines, item["deadlines"])
            old["referenceOwned"] = True
        else:
            old["deadlines"] = merge_deadlines(old["deadlines"], item["deadlines"])
            for field in ("location", "start", "end"):
                if field in item:
                    old.setdefault(field, item[field])
    return len(incoming)


def sync_security(catalog, snapshot=None):
    import yaml

    if snapshot is None:
        _, snapshot = fetch(FEED, ("text/plain", "text/yaml", "application/yaml", "application/x-yaml"))
    try:
        rows = yaml.safe_load(snapshot)
        if not isinstance(rows, list) or len(rows) < 50:
            raise ValueError("The Security Deadlines feed did not contain the expected catalog.")
        return merge_reference(catalog, rows)
    except (yaml.YAMLError, AttributeError, KeyError, TypeError) as exc:
        raise ValueError("The Security Deadlines feed could not be parsed.") from exc
