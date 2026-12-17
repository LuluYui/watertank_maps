# Water Tank Mission Planner

A static web app for planning the deployment of emergency water tanks during a water supply interruption. It covers the area around Hin Keng Estate, Sha Tin, Hong Kong: a 1 km study radius around 22.3649590, 114.1736230. You draw the affected area on a map, place tanks by hand, and the app estimates demand, scores each tank location, and reports coverage and water wagon trips. Everything runs in the browser; there is no backend.

## Features

- **Affected areas.** Draw one or more polygons on the map. Edit, drag, and delete them with the map toolbar.
- **Storey-based demand.** Only buildings with block type `Tower` are counted. A tower is affected when a point on its footprint (computed with Turf `pointOnFeature`) lies inside an affected polygon.
  - Storeys: the recorded `Storeys` value if it is greater than 0. Otherwise `round((TopHeight - BaseHeight) / 3 m)`, with a minimum of 1. If neither is available, the building is flagged as "storeys missing" and counted as 0 storeys.
  - Population = storeys x flats per storey x persons per flat.
  - Daily demand (L) = population x litres per person per day.
  - Defaults: 8 flats per storey, 3 persons per flat, 10 L per person per day. All are editable in the side panel.
- **Tank markers.** Place tanks with the marker tool, which shows a water-drop preview while placing. Default capacity is 1,000 L and can be changed in the tank popup. Placed markers show a compact capacity label (for example, `1k` for 1,000 L), and the popup stats list the exact capacity. Each tank gets a suitability score from 0 to 100 (included in `tanks.csv`):
  - Access, 0 to 40: based on the straight-line distance to the nearest drivable OpenStreetMap road. Full marks at 30 m or less, 0 at 100 m or more, linear in between. Drivable means `motorway`, `trunk`, `primary`, `secondary`, `tertiary` (and their `_link` variants), `unclassified`, `residential`, `service`, or `living_street`, excluding ways tagged `access=no` or `access=private`.
  - Demand, 0 to 60: the affected population within the global service range (default 100 m, editable as **Service range (m)** in the side panel) of the tank, compared with the number of people one fill serves (capacity / litres per person per day), capped at 100%.
  - A tank inside a building footprint scores 0 and is excluded from coverage and capacity.
  - Markers are coloured by score: good at 70 or more, fair at 40 to 69, poor below 40 or inside a building (grey while scoring is pending). Warnings are listed in the tank popup.
- **Dashboard.** The side panel shows affected buildings, flagged buildings, population, daily demand, tank counts, and suitable capacity. Coverage:
  - Each affected tower is assigned to the nearest suitable tank within the service range, so no one is counted twice.
  - Coverage is the share of affected population assigned to a tank.
  - Refills per day: each tank's assigned demand divided by its capacity, rounded up, then summed.
  - Wagon trips per day: covered demand divided by wagon capacity (default 9,000 L, editable), rounded up.
- **Persistence.** The plan (areas, tanks, parameters) is saved to the browser's `localStorage` on every change and restored on reload. The **Reset** button clears the plan and restores default assumptions after a confirmation.
- **Demo.** The **Load demo** button loads a sample plan from `public/data/demo_polygon.json` (affected polygons and tank points around Hin Keng).
- **Export.** Three downloads from the side panel:
  - `plan.geojson`: affected areas and tanks, with the parameters and summary figures in a top-level `metadata` object.
  - `affected-buildings.csv`: one row per affected building (ID, names, storeys and their source, population, demand, covered, assigned tank). The panel button is labelled `buildings.csv`; the downloaded file is `affected-buildings.csv`.
  - `tanks.csv`: one row per tank (position, capacity, score, served and assigned population, road distance, refills per day, warnings). The served-population column header includes the service range (for example, `ServedPopulation100m` at the default range).
  - Both CSV files start with a UTF-8 BOM so Excel displays Chinese building names correctly.

The map also shows building footprints, 3D pedestrian network routes, and OSM roads as toggleable layers. Pedestrian routes are for display only and are not used in any calculation.

## Quick start

Requires Node.js and npm.

```
npm install
npm run dev        # development server
npm run build      # type-check and build to dist/
npm run preview    # serve the built site locally
```

The generated map data in `public/data/` is committed, so you do not need to run the preprocessing step to use the app. The map background tiles load from OpenStreetMap, so an internet connection is needed to see them.

## Regenerating the data

You only need this to refresh the datasets or change the study area.

1. Place these two archives in `data/` (they are large, third-party files and are not committed; `*.zip` is git-ignored):
   - `Building_FGDB.zip` (Hong Kong Lands Department Building FGDB, containing `Building_Outline.gdb`)
   - `3D_Pedestrian_Network_FGDB.zip` (Hong Kong Lands Department 3D Pedestrian Network FGDB, containing `3DPN_P2.gdb`)

   Obtain both from the Hong Kong government open data source for these datasets.
2. Install GDAL (`ogr2ogr`). The script looks for it in this order:
   1. The `OGR2OGR_PATH` environment variable (full path to the executable). If set but not runnable, the script stops with an error.
   2. `ogr2ogr` on `PATH`.
   3. On Windows, a QGIS install under `C:\Program Files\QGIS <version>\bin\ogr2ogr.exe` (the newest version found; the default expected path is `C:\Program Files\QGIS 3.44.12\bin\ogr2ogr.exe`).
3. Make sure the machine can reach an Overpass API server. The script fetches OpenStreetMap roads from `overpass-api.de` and falls back to two other public mirrors. Set `OVERPASS_URL` (one URL, or several separated by commas) to use your own.
4. Run:

   ```
   npm run preprocess
   ```

   (`npm run data:build` is an alias.)

The script clips the data to the 1 km circle, reprojects from EPSG:2326 (Hong Kong 1980 Grid) to WGS84, and writes:

- `public/data/buildings.geojson`: active building footprints
- `public/data/pedestrian-routes.geojson`: enabled pedestrian routes
- `public/data/osm-roads.geojson`: OSM highway ways
- `public/data/metadata.json`: study area, sources, filters, feature counts, and generation time

`public/data/demo_polygon.json` is a hand-made file and is not generated by the script.

## Project structure

```
src/
  main.ts          Map setup, drawing tools, data loading, plan lifecycle (restore, demo, reset)
  config.ts        Study area constants and default demand parameters
  demand.ts        Storey resolution, tower selection, population and demand
  suitability.ts   Tank scoring and drivable road filtering
  assignment.ts    Nearest-tank assignment, coverage, refills, wagon trips
  panel.ts         Side panel: assumptions, dashboard, buttons
  storage.ts       localStorage save/load with validation
  exporter.ts      GeoJSON and CSV export
  types.ts         Types for dataset metadata and feature properties
  style.css        Styles
scripts/
  preprocess.mjs   Builds the datasets in public/data/ with ogr2ogr and Overpass
public/data/       Generated datasets (committed) and the demo plan
data/              Source archives for preprocessing (not committed)
```

## Assumptions and limitations

- All distances are straight-line (geodesic), not walking or driving routes. There is no routing.
- Parameters are global. Every building uses the same flats per storey, persons per flat, and litres per person per day; real buildings vary.
- Storeys come from the recorded value when present, otherwise from building height at 3 m per storey. Podiums, double-height floors, and non-residential floors are not modelled.
- Only `Tower` buildings count toward demand. Other building types are ignored.
- A tower is either inside an affected area or not, based on one point on its footprint; partial coverage of a footprint is not modelled.
- Road access is judged from OSM tags. Real access, parking space, ground level, and permission to place a tank are not checked.
- Demand is a single daily figure. There is no time dimension, no supply from existing sources, and no tank fill schedule.
- The plan is stored only in the current browser (`localStorage`). It is not shared between devices or users; use the export buttons to keep or share a plan.
- Data is a snapshot of the committed files and may be out of date.

## Data sources and attribution

- Building footprints: Hong Kong Lands Department, Building FGDB (`Building_Outline.gdb`, layer `Building`, filtered to `Status = 'Active'`).
- Pedestrian routes: Hong Kong Lands Department, 3D Pedestrian Network FGDB (`3DPN_P2.gdb`, layer `PedestrianRoute`, filtered to `Enabled = 1`).
- Roads: OpenStreetMap contributors, fetched through the Overpass API, available under the Open Database License (ODbL 1.0). See <https://www.openstreetmap.org/copyright>.
- Map tiles: OpenStreetMap, (c) OpenStreetMap contributors, loaded from `tile.openstreetmap.org` and subject to the OSM tile usage policy.
- Libraries: Leaflet, Leaflet-Geoman, Turf.js, Vite, TypeScript.
