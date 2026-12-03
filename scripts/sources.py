"""Read public conference websites and extract source-linked metadata."""

import http.client
import ipaddress
import json
import re
import socket
from datetime import date, datetime, time, timedelta, timezone
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

MAX_BYTES = 3_000_000
BLOCKS = {"article", "br", "dd", "div", "dt", "h1", "h2", "h3", "h4", "h5", "h6",
          "li", "p", "section", "table", "tr"}
SKIP = {"script", "style", "noscript", "s", "del", "strike", "footer"}
CFP_LINK = re.compile(r"\b(?:call[ -]*for[ -]*(?:papers|submissions)|cfp|important[ -]*dates)\b", re.I)
EXCLUDED_TRACK = re.compile(r"\b(?:workshops?|posters?|demos?|tutorials?|doctor(?:al|ate)|artifacts?|"
                            r"late.breaking|camera.ready|final papers?|proposals?)\b", re.I)
PAPER = re.compile(r"\b(?:paper\s+submissions?(?:\s+(?:deadline|due))?|"
                   r"(?:full|regular|main track)\s+papers?\s+(?:due|deadline)|"
                   r"complete paper submissions?|(?:deadline|due date)\s+for\s+(?:full\s+)?papers?|"
                   r"(?:call for )?technical papers?\s+deadline|"
                   r"(?:full |regular )?papers?\s+(?:due|deadline))\b", re.I)
ABSTRACT = re.compile(r"\babstract\s+(?:registrations?|submissions?|deadline|due)\b|"
                      r"\bregistration\s*\([^)]*\babstract\b", re.I)
REGISTRATION = re.compile(r"\b(?:paper|mandatory|title)\s+registration\b", re.I)
WORKSHOP_HEADING = re.compile(r"^workshop papers\s*:?$", re.I)
CYCLE = re.compile(r"^((?:Cycle|Round|Issue|Deadline)\s*[1-9]\d?|"
                   r"(?:Spring|Summer|Fall|Autumn|Winter)(?: (?:Cycle|Deadline))?)"
                   r"(?: Deadline)?\s*[:.–-]?$", re.I)
MONTH = r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
DATE = re.compile(
    rf"\b(?:(?P<iso>20\d{{2}}-\d{{2}}-\d{{2}})|"
    rf"(?P<month1>{MONTH})\.?\s+(?P<day1>\d{{1,2}})(?:st|nd|rd|th)?(?:,\s*|\s+)(?P<year1>20\d{{2}})|"
    rf"(?P<day2>\d{{1,2}})(?:st|nd|rd|th)?\s+(?P<month2>{MONTH})\.?(?:,\s*|\s+)(?P<year2>20\d{{2}}))\b", re.I)
EVENT_RANGE = re.compile(
    rf"^(?:(?P<month1>{MONTH})\.?\s+(?P<first1>\d{{1,2}})\s*(?:[-–—]|to)\s*(?P<last1>\d{{1,2}})|"
    rf"(?P<first2>\d{{1,2}})\s*(?:[-–—]|to)\s*(?P<last2>\d{{1,2}})\s+(?P<month2>{MONTH})\.?)"
    rf"(?:,\s*|\s+)(?P<year>20\d{{2}})(?:\s*[·|]\s*(?P<place>[^·|]+))?$", re.I)
EVENT_LABEL = re.compile(r"^(?:Conference|Symposium)(?: dates?|\s*(?:&|and)\s*workshops?)?[ :]*$", re.I)
CLOCK = re.compile(r"(?<![\d:+-])(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?!\d)", re.I)
ZONE = re.compile(r"(?:Anywhere on Earth|\bAoE\b|\b(?:UTC|GMT)\s*[+−-]\s*\d{1,2}(?::\d{2})?|"
                  r"\b(?:UTC|GMT|PST|PDT|EST|EDT|CST|CDT|CET|CEST|KST|JST)\b)", re.I)


def web_url(value):
    if not isinstance(value, str) or not 0 < len(value) <= 600 or re.search(r"[\s\\\x00-\x1f\x7f]", value):
        raise ValueError("Enter a public HTTP or HTTPS website.")
    parts = urlsplit(value)
    if parts.scheme not in {"https", "http"} or not parts.hostname or parts.username or parts.password:
        raise ValueError("Enter a public HTTP or HTTPS website.")
    if parts.port is not None or "." not in parts.hostname or parts.hostname.endswith("."):
        raise ValueError("Use the official domain without a port number.")
    host = parts.hostname.encode("idna").decode("ascii")
    if not re.fullmatch(r"[a-z0-9.-]+", host):
        raise ValueError("Use a public conference domain.")
    return urlunsplit((parts.scheme, host, quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~"),
                       quote(parts.query, safe="=&?/%:@!$'()*+,;[]-._~"), ""))


def public_addresses(host, port):
    addresses = list(dict.fromkeys(record[4][0] for record in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)))
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if not ip.is_global or ip.is_multicast or ip.is_reserved or (
            ip.version == 6 and (ip.ipv4_mapped or address.startswith(("64:ff9b:", "2002:")))):
            raise ValueError("The website must resolve to a public IP address.")
    return addresses


def fetch(url, media_types):
    """Pin the checked address for each connection, including redirects."""
    for _ in range(5):
        url = web_url(url)
        parts = urlsplit(url)
        secure = parts.scheme == "https"
        port = 443 if secure else 80
        addresses = public_addresses(parts.hostname, port)
        if not addresses:
            raise OSError("No public address found")
        conn_class = http.client.HTTPSConnection if secure else http.client.HTTPConnection
        last_error = None
        for address in addresses[:4]:
            conn = conn_class(parts.hostname, port, timeout=8)
            conn._create_connection = lambda _destination, timeout, source_address: socket.create_connection(
                (address, port), timeout, source_address)
            try:
                conn.request("GET", parts.path + (f"?{parts.query}" if parts.query else ""),
                             headers={"User-Agent": "VenueWatch/1.0 (conference metadata)",
                                      "Accept": ", ".join(media_types)})
                with conn.getresponse() as response:
                    if response.status in {301, 302, 303, 307, 308} and response.getheader("Location"):
                        url = urljoin(url, response.getheader("Location"))
                        break
                    if response.status != 200:
                        raise OSError(f"HTTP {response.status}")
                    media_type = response.headers.get_content_type()
                    if media_type not in media_types:
                        raise ValueError(f"Unsupported media type {media_type}")
                    data = response.read(MAX_BYTES + 1)
                    if len(data) > MAX_BYTES:
                        raise ValueError("Source is larger than the size limit")
                    return url, data.decode(response.headers.get_content_charset() or "utf-8", errors="replace")
            except (OSError, http.client.HTTPException) as exc:
                last_error = exc
            finally:
                conn.close()
        else:
            raise last_error or OSError("No reachable address")
    raise ValueError("Too many redirects")


def clean(text):
    return " ".join(text.replace("\u200b", "").split())


class Page(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.rows, self.links, self.structured = [], [], []
        self.current, self.anchor = [], None
        self.skip, self.title, self.jsonld = [], "", None
        self.in_title = False
        self.feed(html)
        self.flush()

    def flush(self):
        value = clean("".join(self.current))
        if value:
            self.rows.append(value)
        self.current = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in SKIP:
            self.skip.append(tag)
            if len(self.skip) == 1 and tag == "script" and attrs.get("type") == "application/ld+json":
                self.jsonld = []
        if self.skip:
            return
        if tag in BLOCKS:
            self.flush()
        if tag in {"td", "th"}:
            self.current.append(" ")
        if tag == "a" and attrs.get("href"):
            self.anchor = (attrs["href"], [])
        if tag == "title":
            self.in_title = True

    def handle_endtag(self, tag):
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
                if not self.skip and self.jsonld is not None:
                    try:
                        self.structured.append(json.loads("".join(self.jsonld)))
                    except (ValueError, RecursionError):
                        pass
                    self.jsonld = None
            return
        if tag in BLOCKS:
            self.flush()
        if tag in {"td", "th"}:
            self.current.append(" ")
        if tag == "a" and self.anchor:
            href, chunks = self.anchor
            self.links.append((href, clean("".join(chunks))))
            self.anchor = None
        if tag == "title":
            self.in_title = False
            self.flush()

    def handle_data(self, text):
        if self.skip:
            if self.jsonld is not None:
                self.jsonld.append(text)
            return
        self.current.append(text)
        if self.anchor:
            self.anchor[1].append(text)
        if self.in_title:
            self.title += text


def calendar_day(match):
    try:
        if match["iso"]:
            return date.fromisoformat(match["iso"])
        month = (match["month1"] or match["month2"])[:3].title()
        month_number = datetime.strptime(month, "%b").month
        return date(int(match["year1"] or match["year2"]), month_number, int(match["day1"] or match["day2"]))
    except ValueError:
        return None


def add_time(item, text):
    clock, zone = CLOCK.search(text), ZONE.search(text)
    if not clock or not zone:
        return
    hours, minutes, seconds = map(int, (clock[1], clock[2], clock[3] or "0"))
    suffix = (clock[4] or "").lower().replace(".", "")
    if suffix:
        if not 1 <= hours <= 12:
            return
        hours = hours % 12 + (12 if suffix == "pm" else 0)
    name = zone[0].upper().replace("−", "-").replace(" ", "")
    offsets = {"AOE": -12, "ANYWHEREONEARTH": -12, "UTC": 0, "GMT": 0,
               "PST": -8, "PDT": -7, "EST": -5, "EDT": -4,
               "CDT": -5, "CET": 1, "CEST": 2, "KST": 9, "JST": 9}
    offset = offsets.get(name)
    fixed_offset = re.fullmatch(r"(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?", name)
    if fixed_offset:
        sign, hh, mm = fixed_offset.groups()
        offset = (int(hh) + int(mm or "0") / 60) * (-1 if sign == "-" else 1)
    if offset is None:  # CST has several meanings.
        return
    try:
        instant = datetime.combine(date.fromisoformat(item["date"]), time(hours, minutes, seconds),
                                   timezone(timedelta(hours=offset)))
    except ValueError:
        return
    item.update(time=instant.strftime("%H:%M:%S" if seconds else "%H:%M"),
                zone="AoE" if name in {"AOE", "ANYWHEREONEARTH"} else name,
                at=instant.isoformat())


def extract_deadlines(page, url, venue_kind="conference"):
    dates = []
    cycle = ""
    general = ""
    workshop_section = False
    for i, row in enumerate(page.rows):
        if heading := CYCLE.fullmatch(row):
            cycle = heading[1].title()
            workshop_section = False
        if venue_kind != "workshop" and WORKSHOP_HEADING.fullmatch(row):
            workshop_section = True
        if re.search(r"\b(?:all (?:the )?deadlines|important (?:dates|information)|all submissions must be received)\b", row, re.I):
            workshop_section = False
            if ZONE.search(row):
                general = row
        if workshop_section or len(row) > 180 or EXCLUDED_TRACK.search(row):
            continue
        kind = "abstract" if ABSTRACT.search(row) else "registration" if REGISTRATION.search(row) else "paper" if PAPER.search(row) else None
        if not kind:
            continue
        text = row
        if not DATE.search(text) and i + 1 < len(page.rows):
            next_row = page.rows[i + 1]
            if len(next_row) <= 100 and not re.search(r"registration|notification|deadline|camera.ready", next_row, re.I):
                text += " " + next_row
        matches = list(DATE.finditer(text))
        if len(matches) != 1:
            continue
        day = calendar_day(matches[0])
        if day is None:
            continue
        item = {"kind": kind, "cycle": cycle, "date": day.isoformat(), "source": url}
        add_time(item, text)
        if "at" not in item and general:
            local_zone = ZONE.search(text)
            zone = local_zone[0] if local_zone else ZONE.search(general)[0]
            local_clock = CLOCK.search(text)
            general_clock = CLOCK.search(general)
            clock = local_clock or general_clock
            if clock:
                add_time(item, f"{clock[0]} {zone}")
        if item not in dates:
            dates.append(item)
    return dates


def event_metadata(nodes):
    for node in nodes:
        if isinstance(node, list):
            result = event_metadata(node)
            if result:
                return result
        if not isinstance(node, dict):
            continue
        if "@graph" in node:
            result = event_metadata([node["@graph"]])
            if result:
                return result
        types = node.get("@type", [])
        if isinstance(types, str):
            types = [types]
        if not isinstance(types, list) or not set(type_name for type_name in types if isinstance(type_name, str)).intersection(
                {"Event", "EducationEvent", "BusinessEvent"}):
            continue
        result = {}
        for key, field in (("startDate", "start"), ("endDate", "end")):
            try:
                result[field] = date.fromisoformat(node[key][:10]).isoformat()
            except (KeyError, ValueError, TypeError):
                pass
        location = node.get("location")
        if isinstance(location, dict):
            address = location.get("address")
            if isinstance(address, dict):
                parts = [address.get(k) for k in ("addressLocality", "addressRegion", "addressCountry")]
                location = ", ".join(part for part in parts if isinstance(part, str) and part)
            else:
                location = address or location.get("name")
        if isinstance(location, str) and (place := clean(location)):
            result["location"] = place[:120]
        if result:
            return result
    return {}


def event_range(page):
    for i, row in enumerate(page.rows):
        match = EVENT_RANGE.fullmatch(row)
        if not match or not (match["place"] or (i and EVENT_LABEL.fullmatch(page.rows[i - 1]))):
            continue
        month = datetime.strptime((match["month1"] or match["month2"])[:3].title(), "%b").month
        year = int(match["year"])
        try:
            start = date(year, month, int(match["first1"] or match["first2"]))
            end = date(year, month, int(match["last1"] or match["last2"]))
        except ValueError:
            continue
        if end < start:
            continue
        result = {"start": start.isoformat(), "end": end.isoformat(), "edition": year}
        if match["place"]:
            result["location"] = clean(match["place"])[:120]
        return result
    return {}


def linked_cfps(page, url):
    host = urlsplit(url).hostname.removeprefix("www.")
    candidates = []
    for href, label in page.links:
        try:
            candidate = web_url(urljoin(url, href))
        except ValueError:
            continue
        parts = urlsplit(candidate)
        if (candidate != url and parts.hostname.removeprefix("www.") == host
                and not parts.path.lower().endswith(".pdf") and not EXCLUDED_TRACK.search(label + " " + parts.path)
                and (CFP_LINK.search(label) or CFP_LINK.search(parts.path))
                and candidate not in candidates):
            candidates.append(candidate)
    return candidates[:3]


def discover(venue):
    candidates = list(dict.fromkeys(filter(None, [venue.get("cfp"), venue["url"]])))
    seen = set()
    source_failures = 0
    best = []
    best_score = (0, 0)
    best_source = None
    metadata = {}
    for candidate in candidates:
        if candidate in seen or len(seen) >= 5:
            continue
        seen.add(candidate)
        try:
            url, html = fetch(candidate, ("text/html", "application/xhtml+xml"))
            page = Page(html)
            found_metadata = event_metadata(page.structured) or event_range(page)
            for key, value in found_metadata.items():
                metadata.setdefault(key, value)
            rows = extract_deadlines(page, url, venue.get("kind", "conference"))
        except (ValueError, OSError, http.client.HTTPException, LookupError, RecursionError) as exc:
            source_failures += 1
            print(f"Website could not be read for {venue['id']}: {type(exc).__name__}")
            continue
        if not venue.get("edition"):
            editions = set(re.findall(r"(?<!\d)(20\d{2})(?!\d)", page.title))
            if len(editions) == 1:
                metadata.setdefault("edition", int(editions.pop()))
        if candidate == venue["url"] and not venue.get("cfp"):
            candidates.extend(linked_cfps(page, url))
        score = (sum(row["kind"] == "paper" for row in rows), sum(row["kind"] == "abstract" for row in rows))
        if score > best_score or (any(score) and score == best_score and best_source == venue["url"]):
            best, best_source, best_score = rows, url, score
    if best_source and best_source != venue["url"]:
        venue.setdefault("cfp", best_source)
    for key, value in metadata.items():
        venue.setdefault(key, value)
    original = venue["deadlines"]
    known = {(row["kind"], row["cycle"]): row for row in original}
    for row in best:
        key = (row["kind"], row["cycle"])
        if row["kind"] == "abstract":
            registration_key = ("registration", row["cycle"])
            registration = known.get(registration_key)
            if registration and registration["date"] == row["date"]:
                known.pop(registration_key)
                known.setdefault(key, {**registration, "kind": "abstract"})
        same_day = next((existing for existing in original if existing["kind"] == row["kind"]
                         and existing["date"] == row["date"]), None)
        old = known.get(key) or same_day
        if old and old.get("verified"):
            if old["date"] == row["date"] and ("at" in old or "at" not in row):
                continue
            if old["source"] != row["source"] or ("at" in old and "at" not in row):
                continue
            row["verified"] = True
        if same_day:
            known.pop((same_day["kind"], same_day["cycle"]), None)
        known[key] = row
    venue["deadlines"] = sorted(known.values(), key=lambda item: (item["date"], item["kind"], item["cycle"]))
    venue["discovery"] = "found" if venue["deadlines"] else "unavailable" if source_failures == len(seen) else "pending"
