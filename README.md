# طريقك — Cairo public transport finder (prototype)

Installable web app (PWA) that finds the nearest line between two points in Greater Cairo:
microbuses, CTA buses and the three Cairo Metro lines, plus an opt-in GPS trip recorder whose
traces can be exported as GeoJSON. The «كل الخطوط» screen lists every surveyed line (905 lines,
2,930 stops) by mode, draws a chosen line with its stops, and finds the lines that stop near a
point.

## Run locally
    python3 -m http.server 8123 --directory .
then open http://localhost:8123 (service worker and geolocation need http://localhost or https).

## Deploy
Static site, no build step: upload this folder (minus node_modules/ and tools/) to any
HTTPS host — GitHub Pages, Cloudflare Pages, Netlify. HTTPS is required for the
install prompt and for GPS.

## Basemap
Tiles come from https://tile.openstreetmap.org (© OpenStreetMap contributors) and are
cached by the service worker for re-visits only, never pre-fetched. The OSM tile
servers are donation-funded and not for heavy use: for a public launch, set a keyed
provider URL in localStorage key `mb_tiles` (MapTiler, Stadia, Thunderforest, or
self-hosted tiles). The tile URL is read at runtime so it can be switched without a rebuild.

## Data and licences
- Metro lines and stations: station coordinates from Wikidata (P625), station set validated
  against OpenStreetMap route relations; lines are drawn station-to-station.
- BRT: no open geometry source exists, so the line is drawn approximately from the published
  station list (phase 1 stations in operation, plus the Moqattam extension) and is labelled
  approximate in the app. Station order from Almasry Alyoum and Cairo360, names cross-checked
  with the Cairo governorate transport page.
- Route/stop data: Transport for Cairo GTFS (Greater Cairo bus network), CC BY-NC-SA.
  Citation shown in the app:
  "Transport for Cairo. (2026). [Cairo] GTFS for Public Road-Transport [Data set]. Transport for Cairo."
  Source: https://data.transportforcairo.com/catalogue/#/document/88 — licence
  https://creativecommons.org/licenses/by-nc-sa/4.0/ . Fieldwork 2019–2023; the feed's service
  calendar ends 2025-12-31, so the app shows lines and stops, never departure times.
  Non-commercial use only, attribution required, derived data under the same licence.
- Map tiles: © OpenStreetMap contributors, ODbL.
- Code: MIT, see LICENSE. The GTFS-derived route data keeps its CC BY-NC-SA terms, so the app
  stays non-commercial.

## Community traces
Riders can upload a recorded trace from the app (opens a prefilled GitHub issue). `python3 tools/merge_traces.py` reviews open "مسار" issues and merges valid ones into `data/community.json`. Rail data: OpenStreetMap contributors (ODbL), HOT/HDX snapshot 2026-11-15.
