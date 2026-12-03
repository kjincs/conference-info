# Venue Watch

Venue Watch is a shared conference deadline and publication tracker. The initial catalog covers security and privacy and includes a cross-disciplinary conference with a cyber-physical security track.

## Add a conference

Choose **Add conference** on the site, enter the name and official website or call for papers, then create the prefilled GitHub issue. The optional abbreviation helps match venue citations. A GitHub account with write access to this repository can submit to the shared catalog.

GitHub Actions saves each accepted venue in the repository, checks the official site for paper and abstract dates, and looks up publications by the four researchers. If the site has no readable or unambiguous deadline, the entry still appears with a link to the official website. A countdown requires an identifiable cutoff time and time zone.

## Sources and maintenance

- Dates link to the official conference pages. Conference pages that publish app-rendered content or unusual date formats may need a manual entry.
- Publication matches use disambiguated DBLP author records and the researchers’ own lab publication pages. The site links to all four Google Scholar profiles. Publication counts reflect indexed and checked records in the tracked venues.
- The shared [catalog](site/data/catalog.json) stores conference records, verified dates, and checked publications. Add a research area there to expose it in the search filter and submission form. Set the venue URL and call for papers to the new edition when organizers move to a different website.
- [Publication sources](scripts/profiles.json) configure the bibliographies that the workflow reads. Venue aliases and exact DBLP series keys can be added to the catalog to improve matching.

## Preview and deployment

Run `python3 -m http.server 8765 --directory site` and open `http://127.0.0.1:8765/` for a local preview. Run `python3 scripts/refresh.py check` to validate the catalog.

The workflow refreshes the catalog once a day and when a collaborator submits a venue. It can also be run manually from the **Actions** tab. To publish, select **GitHub Actions** in **Settings → Pages**, then run **Update Venue Watch**. GitHub Pages can serve a private site only for eligible GitHub Enterprise Cloud organizations. A private personal repository can have a publicly readable Pages site on a supported plan.
