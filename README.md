# Venue Watch

Venue Watch tracks conferences, workshops, journals, submission deadlines, and group publications. The catalog covers security and privacy, power systems and smart grids, systems and networking, and simulation and modeling.

Each venue displays one latest publication per researcher. Publication year determines recency. For tied years, the alphabetically first title appears.

Venue cards show separate abstract deadlines when available. Page limits for initial submissions are maintained in the catalog under \`pageLimit\`, with the number of pages, an optional note about what counts, and a link to the official guidelines.

## Add a venue

Choose **Add venue**, enter the name and official website, and select a venue type and research area. Then create the prefilled GitHub issue. A GitHub account with write access to this repository can submit to the shared catalog. The optional abbreviation helps match publications.

GitHub Actions saves each accepted venue and looks for publication matches and available conference or workshop deadlines. Journal entries without dated calls link to the publisher’s submission guidelines.

## Weekly refresh

**Update Venue Watch** runs every Monday at 12:23 UTC and processes new submissions separately when they arrive. It checks the [Security & Privacy Conference Deadlines source catalog](https://sec-deadlines.github.io/), the official pages for locally maintained conferences and workshops, and the group bibliographies. The last successful source check appears in the site header. Run the same workflow manually from the **Actions** tab.

The initial power, networking, and journal selections came from the collaborator’s Word lists. Historical workshops link to their archived programs or proceedings. For source-linked dates, verify any tentative dates with the organizer. When an organizer moves to a new website and provides no redirect or current CFP link, update the venue URL in the [catalog](site/data/catalog.json).

[Publication sources](scripts/profiles.json) lists the DBLP and researcher bibliographies checked weekly. The [Google Scholar snapshot](site/data/scholar-publications.json) records the most recent manual review of all four profiles, including listings outside the tracked venues. Verified venue matches in the snapshot take precedence when indexes file workshop papers under their parent conferences or reuse an acronym. Run `python3 scripts/refresh.py publications` to reapply the snapshot locally after editing it.

## Preview and deployment

Run `python3 -m http.server 8765 --directory site` and open `http://127.0.0.1:8765/` for a local preview. Run `python3 scripts/refresh.py check` to validate the catalog. A local online refresh also needs PyYAML.

To publish, select **GitHub Actions** in **Settings → Pages**, then run **Update Venue Watch**. GitHub Pages can serve a private site only for eligible GitHub Enterprise Cloud organizations. A private personal repository can have a publicly readable Pages site on a supported plan.
