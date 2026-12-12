#!/usr/bin/env node

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'public', 'data');
const SOURCE_DIR = path.join(PROJECT_ROOT, 'data');

const CENTER = Object.freeze({ lat: 22.3649590, lng: 114.1736230 });
const RADIUS_M = 1000;
const CIRCLE_STEPS = 1440;
const COORDINATE_PRECISION = 7;
const SOURCE_CRS = 'EPSG:2326';
const TARGET_CRS = 'EPSG:4326';

const QGIS_OGR2OGR = 'C:\\Program Files\\QGIS 3.44.12\\bin\\ogr2ogr.exe';
const DEFAULT_OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const OSM_ROAD_TAGS = [
  'highway',
  'name',
  'name:en',
  'name:zh',
  'ref',
  'service',
  'footway',
  'area',
  'access',
  'foot',
  'bicycle',
  'motor_vehicle',
  'vehicle',
  'bus',
  'motorroad',
  'toll',
  'oneway',
  'lanes',
  'maxspeed',
  'surface',
  'bridge',
  'tunnel',
  'layer',
  'covered',
  'lit',
  'sidewalk',
  'incline',
  'tracktype',
  'smoothness',
  'indoor',
  'level',
  'proposed',
];

function printHelp() {
  console.log(`Usage: node scripts/preprocess.mjs

Regenerates browser-ready WGS84 GeoJSON datasets in public/data/ from the local
FileGDB ZIP archives in data/ (read via GDAL /vsizip/) and OpenStreetMap (Overpass API).

Environment variables:
  OGR2OGR_PATH   Full path to the ogr2ogr executable (overrides PATH and QGIS).
  OVERPASS_URL   Overpass interpreter URL, or comma-separated fallback URLs.

Outputs:
  public/data/buildings.geojson
  public/data/pedestrian-routes.geojson
  public/data/osm-roads.geojson
  public/data/metadata.json`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function canRunOgr2ogr(command) {
  try {
    const { stdout } = await execFileAsync(command, ['--version'], { windowsHide: true });
    return /GDAL/i.test(stdout);
  } catch {
    return false;
  }
}

async function resolveOgr2ogr() {
  const override = process.env.OGR2OGR_PATH?.trim();
  if (override) {
    if (!(await pathExists(override)) || !(await canRunOgr2ogr(override))) {
      throw new Error(
        `OGR2OGR_PATH is set to "${override}", but it could not be executed. ` +
          'Point OGR2OGR_PATH to a valid ogr2ogr executable (for example, ' +
          `"${QGIS_OGR2OGR}").`,
      );
    }
    return override;
  }

  if (await canRunOgr2ogr('ogr2ogr')) {
    return 'ogr2ogr';
  }

  if (process.platform === 'win32') {
    const candidates = [QGIS_OGR2OGR];
    try {
      const entries = await fs.readdir('C:\\Program Files', { withFileTypes: true });
      const qgisDirs = entries
        .filter((entry) => entry.isDirectory() && /^QGIS \d+\.\d+\.\d+$/.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse();
      for (const dir of qgisDirs) {
        candidates.push(path.join('C:\\Program Files', dir, 'bin', 'ogr2ogr.exe'));
      }
    } catch {
      // Fall through to the standard candidate check below.
    }

    for (const candidate of candidates) {
      if ((await pathExists(candidate)) && (await canRunOgr2ogr(candidate))) {
        return candidate;
      }
    }
  }

  throw new Error(
    'GDAL/OGR (ogr2ogr) was not found. Install QGIS with GDAL, add ogr2ogr to PATH, ' +
      `or set OGR2OGR_PATH to the executable (expected at "${QGIS_OGR2OGR}").`,
  );
}

// Vincenty direct geodesic on the WGS84 ellipsoid (millimetre accuracy).
function wgs84Destination(latDeg, lngDeg, azimuthRad, distanceM) {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const b = a * (1 - f);

  const phi1 = (latDeg * Math.PI) / 180;
  const lambda1 = (lngDeg * Math.PI) / 180;
  const sinAlpha1 = Math.sin(azimuthRad);
  const cosAlpha1 = Math.cos(azimuthRad);

  const tanU1 = (1 - f) * Math.tan(phi1);
  const u1 = Math.atan(tanU1);
  const sinU1 = Math.sin(u1);
  const cosU1 = Math.cos(u1);
  const sigma1 = Math.atan2(tanU1, cosAlpha1);

  const sinAlpha = cosU1 * sinAlpha1;
  const cos2Alpha = 1 - sinAlpha * sinAlpha;
  const uSq = (cos2Alpha * (a * a - b * b)) / (b * b);
  const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
  const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));

  let sigma = distanceM / (b * A);
  let previousSigma;
  do {
    const cos2SigmaM = Math.cos(2 * sigma1 + sigma);
    const sinSigma = Math.sin(sigma);
    const cosSigma = Math.cos(sigma);
    const deltaSigma =
      B *
      sinSigma *
      (cos2SigmaM +
        (B / 4) *
          (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
            (B / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
    previousSigma = sigma;
    sigma = distanceM / (b * A) + deltaSigma;
  } while (Math.abs(sigma - previousSigma) > 1e-12);

  const cos2SigmaM = Math.cos(2 * sigma1 + sigma);
  const sinSigma = Math.sin(sigma);
  const cosSigma = Math.cos(sigma);
  const tmp = sinU1 * sinSigma - cosU1 * cosSigma * cosAlpha1;
  const phi2 = Math.atan2(
    sinU1 * cosSigma + cosU1 * sinSigma * cosAlpha1,
    (1 - f) * Math.hypot(sinAlpha, tmp),
  );
  const C = (f / 16) * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
  const L =
    Math.atan2(sinSigma * sinAlpha1, cosU1 * cosSigma - sinU1 * sinSigma * cosAlpha1) -
    (1 - C) *
      f *
      sinAlpha *
      (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));

  return [((lambda1 + L) * 180) / Math.PI, (phi2 * 180) / Math.PI];
}

function buildStudyCircle() {
  const ring = [];
  for (let i = 0; i < CIRCLE_STEPS; i += 1) {
    const azimuth = (i / CIRCLE_STEPS) * 2 * Math.PI;
    ring.push(wgs84Destination(CENTER.lat, CENTER.lng, azimuth, RADIUS_M));
  }
  ring.push([...ring[0]]);
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { center: CENTER, radiusMeters: RADIUS_M },
        geometry: { type: 'Polygon', coordinates: [ring] },
      },
    ],
  };
}

function ringAreaM2(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(sum / 2);
}

function polygonAreaM2(coordinates) {
  if (coordinates.length === 0) return 0;
  const outer = ringAreaM2(coordinates[0]);
  const holes = coordinates.slice(1).reduce((total, ring) => total + ringAreaM2(ring), 0);
  return Math.max(0, outer - holes);
}

function geometryAreaM2(geometry) {
  if (!geometry) return 0;
  if (geometry.type === 'Polygon') return polygonAreaM2(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.reduce((total, polygon) => total + polygonAreaM2(polygon), 0);
  }
  return 0;
}

function lineCoordsLengthM(coords) {
  let total = 0;
  for (let i = 0; i < coords.length - 1; i += 1) {
    total += Math.hypot(coords[i + 1][0] - coords[i][0], coords[i + 1][1] - coords[i][1]);
  }
  return total;
}

function geometryLengthM(geometry) {
  if (!geometry) return 0;
  if (geometry.type === 'LineString') return lineCoordsLengthM(geometry.coordinates);
  if (geometry.type === 'MultiLineString') {
    return geometry.coordinates.reduce((total, line) => total + lineCoordsLengthM(line), 0);
  }
  return 0;
}

function hasUsableGeometry(feature) {
  const { geometry } = feature;
  return Boolean(
    geometry &&
      ((geometry.type === 'Polygon' && geometry.coordinates.length > 0) ||
        (geometry.type === 'MultiPolygon' && geometry.coordinates.length > 0) ||
        (geometry.type === 'LineString' && geometry.coordinates.length > 1) ||
        (geometry.type === 'MultiLineString' && geometry.coordinates.length > 0)),
  );
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function getRingBbox(ring, padding = 0) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX - padding, minY - padding, maxX + padding, maxY + padding];
}

async function writeJson(filePath, data) {
  await fs.writeFile(filePath, JSON.stringify(data), 'utf8');
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

async function runOgr2ogr(ogr2ogr, args, label) {
  try {
    const { stderr } = await execFileAsync(ogr2ogr, args, {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (stderr?.trim()) {
      for (const line of stderr.trim().split(/\r?\n/)) {
        if (/^ERROR \d+:/m.test(line)) {
          throw new Error(`ogr2ogr reported an error while processing ${label}:\n${line}`);
        }
        console.warn(`  [ogr2ogr: ${label}] ${line}`);
      }
    }
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`ogr2ogr failed while processing ${label}:\n${detail}`);
  }
}

async function prepareStudyCircleInSourceCrs(ogr2ogr, workDir) {
  const circle4326 = buildStudyCircle();
  const circle4326Path = path.join(workDir, 'circle_4326.geojson');
  const circle2326Path = path.join(workDir, 'circle_2326.geojson');
  await writeJson(circle4326Path, circle4326);
  await runOgr2ogr(
    ogr2ogr,
    ['-f', 'GeoJSON', '-overwrite', circle2326Path, circle4326Path, '-t_srs', SOURCE_CRS],
    'study circle reprojection',
  );
  const circle2326 = await readJson(circle2326Path);
  return {
    circle2326Path,
    sourceBbox: getRingBbox(circle2326.features[0].geometry.coordinates[0], 2),
    wgs84Bbox: getRingBbox(circle4326.features[0].geometry.coordinates[0]),
  };
}

async function finalizeClippedLayer({
  ogr2ogr,
  clipped2326Path,
  outputPath,
  geometryType,
  measure,
}) {
  const clipped = await readJson(clipped2326Path);
  const features = clipped.features.filter(hasUsableGeometry);

  for (const feature of features) {
    if (measure === 'area') {
      feature.properties.ClippedAreaM2 = round2(geometryAreaM2(feature.geometry));
    } else {
      feature.properties.ClippedLengthM = round2(geometryLengthM(feature.geometry));
    }
  }

  const measuredPath = clipped2326Path.replace(/\.geojson$/, '_measured.geojson');
  await writeJson(measuredPath, {
    type: 'FeatureCollection',
    crs: clipped.crs,
    features,
  });

  await runOgr2ogr(
    ogr2ogr,
    [
      '-f',
      'GeoJSON',
      '-overwrite',
      outputPath,
      measuredPath,
      '-s_srs',
      SOURCE_CRS,
      '-t_srs',
      TARGET_CRS,
      '-nlt',
      geometryType,
      '-lco',
      `COORDINATE_PRECISION=${COORDINATE_PRECISION}`,
      '-lco',
      'RFC7946=YES',
    ],
    path.basename(outputPath),
  );

  const finalCollection = await readJson(outputPath);
  if (finalCollection.features.length === 0) {
    throw new Error(`Reprojection produced 0 features for ${path.basename(outputPath)}.`);
  }
  assertWgs84CoordsNearTarget(finalCollection.features, path.basename(outputPath));
  return finalCollection.features.length;
}

function assertWgs84CoordsNearTarget(features, label) {
  const maxDeltaDeg = 0.02;
  const visit = (coords) => {
    if (typeof coords[0] === 'number') {
      const [lng, lat] = coords;
      if (
        coords.length !== 2 ||
        !Number.isFinite(lng) ||
        !Number.isFinite(lat) ||
        Math.abs(lat - CENTER.lat) > maxDeltaDeg ||
        Math.abs(lng - CENTER.lng) > maxDeltaDeg
      ) {
        throw new Error(
          `Unexpected WGS84 coordinate [${lng}, ${lat}] in ${label}; check CRS handling.`,
        );
      }
      return;
    }
    for (const child of coords) visit(child);
  };

  for (const feature of features) {
    if (!hasUsableGeometry(feature)) {
      throw new Error(`Empty or invalid geometry in reprojected output ${label}.`);
    }
    visit(feature.geometry.coordinates);
  }
}

async function processBuildings({ ogr2ogr, workDir, outputDir, circle2326Path, spat }) {
  const archivePath = path.join(SOURCE_DIR, 'Building_FGDB.zip');
  if (!(await pathExists(archivePath))) {
    throw new Error(`Missing source archive: ${archivePath}`);
  }

  const clippedPath = path.join(workDir, 'buildings_2326.geojson');
  await runOgr2ogr(
    ogr2ogr,
    [
      '-f',
      'GeoJSON',
      '-overwrite',
      clippedPath,
      `/vsizip/${archivePath.replaceAll('\\', '/')}/Building_Outline.gdb`,
      'Building',
      '-spat',
      ...spat.map(String),
      '-clipsrc',
      circle2326Path,
      '-where',
      "Status = 'Active'",
      '-dim',
      'XY',
      '-t_srs',
      SOURCE_CRS,
      '-nlt',
      'MULTIPOLYGON',
    ],
    'active building footprints',
  );

  return finalizeClippedLayer({
    ogr2ogr,
    clipped2326Path: clippedPath,
    outputPath: path.join(outputDir, 'buildings.geojson'),
    geometryType: 'MULTIPOLYGON',
    measure: 'area',
  });
}

async function processPedestrianRoutes({ ogr2ogr, workDir, outputDir, circle2326Path, spat }) {
  const archivePath = path.join(SOURCE_DIR, '3D_Pedestrian_Network_FGDB.zip');
  if (!(await pathExists(archivePath))) {
    throw new Error(`Missing source archive: ${archivePath}`);
  }

  const clippedPath = path.join(workDir, 'pedestrian_routes_2326.geojson');
  await runOgr2ogr(
    ogr2ogr,
    [
      '-f',
      'GeoJSON',
      '-overwrite',
      clippedPath,
      `/vsizip/${archivePath.replaceAll('\\', '/')}/3DPN_P2.gdb`,
      'PedestrianRoute',
      '-spat',
      ...spat.map(String),
      '-clipsrc',
      circle2326Path,
      '-where',
      'Enabled = 1',
      '-dim',
      'XY',
      '-t_srs',
      SOURCE_CRS,
      '-nlt',
      'MULTILINESTRING',
    ],
    'enabled pedestrian routes',
  );

  return finalizeClippedLayer({
    ogr2ogr,
    clipped2326Path: clippedPath,
    outputPath: path.join(outputDir, 'pedestrian-routes.geojson'),
    geometryType: 'MULTILINESTRING',
    measure: 'length',
  });
}

function buildOverpassQuery([minLng, minLat, maxLng, maxLat]) {
  // Query the circle's bounding box so even long segments crossing the circle with
  // no interior nodes are returned; exact circle clipping happens in GDAL afterwards.
  return [
    '[out:json][timeout:60];',
    `way["highway"](${minLat.toFixed(7)},${minLng.toFixed(7)},${maxLat.toFixed(7)},${maxLng.toFixed(7)});`,
    'out tags geom;',
  ].join('');
}

async function fetchOverpassRoads(wgs84Bbox) {
  const override = process.env.OVERPASS_URL?.trim();
  const endpoints = override
    ? override.split(',').map((url) => url.trim()).filter(Boolean)
    : DEFAULT_OVERPASS_ENDPOINTS;
  const query = buildOverpassQuery(wgs84Bbox);
  const body = `data=${encodeURIComponent(query)}`;
  const errors = [];

  for (const endpoint of endpoints) {
    const attempts = endpoint === endpoints[0] && !override ? 4 : 2;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            Accept: 'application/json',
            'User-Agent': 'watertank-mission-planner-preprocess/0.1',
          },
          body,
          signal: AbortSignal.timeout(90_000),
        });

        const text = await response.text();
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`);
        }

        let payload;
        try {
          payload = JSON.parse(text);
        } catch {
          const snippet = text.replace(/\s+/g, ' ').slice(0, 160);
          throw new Error(`non-JSON response (${snippet})`);
        }

        if (typeof payload.error === 'string' && payload.error.length > 0) {
          throw new Error(`Overpass error: ${payload.error.slice(0, 200)}`);
        }
        if (!Array.isArray(payload.elements)) {
          throw new Error('response is missing an elements array');
        }
        if (payload.remark && /error/i.test(payload.remark)) {
          throw new Error(`Overpass runtime remark: ${payload.remark.slice(0, 160)}`);
        }
        if (payload.elements.length === 0) {
          throw new Error('returned 0 road ways (mirror may have an empty or partial database)');
        }

        return { endpoint, payload };
      } catch (error) {
        const reason = error.name === 'AbortError' ? 'request timed out after 90s' : error.message;
        errors.push(`${endpoint} (attempt ${attempt}/${attempts}): ${reason}`);
        console.warn(`  Overpass request failed: ${endpoint} — ${reason}`);
        if (attempt < attempts) {
          await sleep(2000 * attempt);
        }
      }
    }
  }

  throw new Error(
    'Unable to fetch OSM roads from Overpass API. Check network access or set OVERPASS_URL ' +
      'to a reachable Overpass interpreter endpoint.\nAttempts:\n  - ' +
      errors.join('\n  - '),
  );
}

function overpassToGeoJson(payload) {
  const features = [];
  for (const element of payload.elements) {
    if (element.type !== 'way' || !Array.isArray(element.geometry) || element.geometry.length < 2) {
      continue;
    }

    const coordinates = element.geometry.map((node) => [node.lon, node.lat]);
    const tags = element.tags ?? {};
    const properties = {
      osm_id: `way/${element.id}`,
      osm_type: 'way',
      attribution: '© OpenStreetMap contributors',
    };
    for (const key of OSM_ROAD_TAGS) {
      if (tags[key] !== undefined) {
        properties[key] = tags[key];
      }
    }

    const first = coordinates[0];
    const last = coordinates[coordinates.length - 1];
    properties.is_closed = first[0] === last[0] && first[1] === last[1];

    features.push({
      type: 'Feature',
      id: element.id,
      properties,
      geometry: {
        type: 'LineString',
        coordinates,
      },
    });
  }

  return {
    type: 'FeatureCollection',
    features,
  };
}

async function processOsmRoads({ ogr2ogr, workDir, outputDir, circle2326Path, wgs84Bbox }) {
  console.log('Fetching OSM roads around the 1 km study circle from Overpass API...');
  const { endpoint, payload } = await fetchOverpassRoads(wgs84Bbox);
  const rawGeoJson = overpassToGeoJson(payload);
  if (rawGeoJson.features.length === 0) {
    throw new Error(`Overpass (${endpoint}) returned ways, but none had usable line geometry.`);
  }

  const rawPath = path.join(workDir, 'osm_raw_4326.geojson');
  const clippedPath = path.join(workDir, 'osm_roads_2326.geojson');
  await writeJson(rawPath, rawGeoJson);

  await runOgr2ogr(
    ogr2ogr,
    [
      '-f',
      'GeoJSON',
      '-overwrite',
      clippedPath,
      rawPath,
      '-clipsrc',
      circle2326Path,
      '-t_srs',
      SOURCE_CRS,
      '-nlt',
      'MULTILINESTRING',
    ],
    'OSM road circle clipping',
  );

  const count = await finalizeClippedLayer({
    ogr2ogr,
    clipped2326Path: clippedPath,
    outputPath: path.join(outputDir, 'osm-roads.geojson'),
    geometryType: 'MULTILINESTRING',
    measure: 'length',
  });

  return {
    count,
    source: {
      name: 'OpenStreetMap roads via Overpass API',
      attribution: payload.osm3s?.copyright ?? '© OpenStreetMap contributors (ODbL 1.0)',
      license: 'ODbL 1.0',
      endpoint,
      timestampOsmBase: payload.osm3s?.timestamp_osm_base ?? null,
    },
  };
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }

  const ogr2ogr = await resolveOgr2ogr();
  console.log(`Using ogr2ogr: ${ogr2ogr}`);
  console.log(`Target: lat ${CENTER.lat}, lng ${CENTER.lng}, radius ${RADIUS_M} m`);

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'watertank-preprocess-'));
  const stagedDataDir = path.join(workDir, 'data');
  await fs.mkdir(stagedDataDir, { recursive: true });

  try {
    const { circle2326Path, sourceBbox, wgs84Bbox } = await prepareStudyCircleInSourceCrs(
      ogr2ogr,
      workDir,
    );

    console.log('Clipping active building footprints from data/Building_FGDB.zip...');
    const buildingCount = await processBuildings({
      ogr2ogr,
      workDir,
      outputDir: stagedDataDir,
      circle2326Path,
      spat: sourceBbox,
    });
    console.log(`  buildings.geojson: ${buildingCount} features`);

    console.log('Clipping enabled pedestrian routes from data/3D_Pedestrian_Network_FGDB.zip...');
    const routeCount = await processPedestrianRoutes({
      ogr2ogr,
      workDir,
      outputDir: stagedDataDir,
      circle2326Path,
      spat: sourceBbox,
    });
    console.log(`  pedestrian-routes.geojson: ${routeCount} features`);

    const osmResult = await processOsmRoads({
      ogr2ogr,
      workDir,
      outputDir: stagedDataDir,
      circle2326Path,
      wgs84Bbox,
    });
    console.log(`  osm-roads.geojson: ${osmResult.count} features`);

    const metadata = {
      generatedAt: new Date().toISOString(),
      center: { lat: CENTER.lat, lng: CENTER.lng },
      radiusMeters: RADIUS_M,
      crs: TARGET_CRS,
      coordinatePrecision: COORDINATE_PRECISION,
      sources: {
        buildings: {
          name: 'Hong Kong Lands Department Building FGDB',
          archive: 'data/Building_FGDB.zip',
          dataset: 'Building_Outline.gdb',
          layer: 'Building',
          filter: "Status = 'Active'",
          sourceCrs: SOURCE_CRS,
        },
        pedestrianRoutes: {
          name: 'Hong Kong Lands Department 3D Pedestrian Network FGDB',
          archive: 'data/3D_Pedestrian_Network_FGDB.zip',
          dataset: '3DPN_P2.gdb',
          layer: 'PedestrianRoute',
          filter: 'Enabled = 1',
          sourceCrs: 'EPSG:2326 + EPSG:5738 (HKPD height; output XY only)',
        },
        osmRoads: osmResult.source,
      },
      featureCounts: {
        buildings: buildingCount,
        pedestrianRoutes: routeCount,
        osmRoads: osmResult.count,
      },
    };
    await writeJson(path.join(stagedDataDir, 'metadata.json'), metadata);

    await fs.mkdir(OUTPUT_DIR, { recursive: true });
    for (const file of [
      'buildings.geojson',
      'pedestrian-routes.geojson',
      'osm-roads.geojson',
      'metadata.json',
    ]) {
      await fs.copyFile(path.join(stagedDataDir, file), path.join(OUTPUT_DIR, file));
    }

    console.log(`Done. Local datasets written to ${OUTPUT_DIR}`);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`\nPreprocessing failed: ${error.message}`);
  process.exitCode = 1;
});
