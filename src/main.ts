import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import '@geoman-io/leaflet-geoman-free';
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css';
import './style.css';

import { computeAssignment, type AssignmentResult } from './assignment';
import {
  DEFAULT_DEMAND_PARAMS,
  DEFAULT_TANK_CAPACITY_L,
  INITIAL_ZOOM,
  STUDY_CENTER,
  STUDY_RADIUS_M,
  type DemandParams,
} from './config';
import { computeDemand, prepareTowers, type AreaFeature, type DemandResult, type Tower } from './demand';
import {
  downloadBuildingsCsv,
  downloadPlanGeoJson,
  downloadTanksCsv,
  type ExportInput,
} from './exporter';
import { createPanel, type ExportKind } from './panel';
import { loadPlan, savePlan } from './storage';
import {
  prepareScoringData,
  scoreTank,
  suitabilityBand,
  type ScoringData,
  type Suitability,
  type Tank,
} from './suitability';
import type {
  BuildingProperties,
  DatasetMetadata,
  OsmRoadProperties,
  PedestrianRouteProperties,
} from './types';

const DATA_BASE_URL = `${import.meta.env.BASE_URL}data`;

const map = L.map('map', {
  center: [STUDY_CENTER.lat, STUDY_CENTER.lng],
  zoom: INITIAL_ZOOM,
  minZoom: 11,
  maxZoom: 20,
});

L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxNativeZoom: 19,
  maxZoom: 20,
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const studyCircle = L.circle([STUDY_CENTER.lat, STUDY_CENTER.lng], {
  radius: STUDY_RADIUS_M,
  color: '#2563eb',
  weight: 2,
  dashArray: '6 4',
  fillColor: '#3b82f6',
  fillOpacity: 0.04,
  interactive: false,
  pmIgnore: true,
}).addTo(map);

L.circleMarker([STUDY_CENTER.lat, STUDY_CENTER.lng], {
  pmIgnore: true,
  radius: 5,
  color: '#1d4ed8',
  weight: 2,
  fillColor: '#ffffff',
  fillOpacity: 1,
})
  .bindTooltip('Study target (1 km radius)', { direction: 'top', offset: [0, -8] })
  .addTo(map);

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatPopup(title: string, rows: Array<[string, unknown]>): string {
  const body = rows
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`)
    .join('');
  return `<div class="feature-popup"><h3>${escapeHtml(title)}</h3><dl>${body}</dl></div>`;
}

function showNotice(message: string): void {
  let notice = document.querySelector<HTMLDivElement>('.data-notice');
  if (!notice) {
    notice = document.createElement('div');
    notice.className = 'data-notice';
    notice.setAttribute('role', 'status');
    document.body.appendChild(notice);
  }
  notice.textContent = message;
  notice.hidden = false;
}

async function fetchJson<T>(fileName: string): Promise<T> {
  const response = await fetch(`${DATA_BASE_URL}/${fileName}`);
  if (!response.ok) {
    throw new Error(`${fileName}: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

const BUILDING_STYLE: L.PathOptions = {
  color: '#b45309',
  weight: 1,
  dashArray: undefined,
  fillColor: '#f59e0b',
  fillOpacity: 0.45,
};
const AFFECTED_STYLE: L.PathOptions = {
  color: '#991b1b',
  weight: 1.5,
  dashArray: undefined,
  fillColor: '#ef4444',
  fillOpacity: 0.75,
};
const FLAGGED_STYLE: L.PathOptions = {
  color: '#5b21b6',
  weight: 2,
  dashArray: '4 3',
  fillColor: '#a78bfa',
  fillOpacity: 0.75,
};

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const capacityFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

// --- Affected areas: Geoman drawing and demand recompute ---

// Above the canvas-rendered buildings (overlay pane, z 400) so the outline stays draggable.
map.createPane('affectedArea').style.zIndex = '450';

map.pm.addControls({
  position: 'topleft',
  drawPolygon: true,
  editMode: true,
  dragMode: true,
  removalMode: true,
  drawMarker: true,
  drawCircleMarker: false,
  drawPolyline: false,
  drawRectangle: false,
  drawCircle: false,
  drawText: false,
  cutPolygon: false,
  rotateMode: false,
});
const AREA_PATH_STYLE: L.PathOptions = { color: '#0369a1', weight: 3, fillColor: '#38bdf8', fillOpacity: 0.12 };

/** Self-contained water-drop preview for Geoman's marker tool, avoiding Leaflet's missing default PNG. */
const tankPreviewIcon = L.divIcon({
  className: 'tank-preview-marker',
  html: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="#2563eb" stroke="#ffffff" stroke-width="1.5" d="M12 2C8 7 5 10.5 5 14a7 7 0 0 0 14 0c0-3.5-3-7-7-12z"/></svg>',
  iconSize: [24, 24],
  iconAnchor: [12, 22],
  tooltipAnchor: [0, 0],
});

map.pm.setGlobalOptions({
  snappable: false,
  // Markers otherwise stay in draw mode, so clicking a tank to open its popup would place another one.
  continueDrawing: false,
  panes: { layerPane: 'affectedArea' },
  pathOptions: AREA_PATH_STYLE,
  markerStyle: { icon: tankPreviewIcon },
});

const demandParams: DemandParams = { ...DEFAULT_DEMAND_PARAMS };
const areaLayers = new Set<L.Polygon>();
let towers: Tower[] = [];
let buildingPaths = new Map<number, L.Path>();
let demand: DemandResult = computeDemand([], [], demandParams);
let assignment: AssignmentResult = computeAssignment(
  [],
  demand,
  [],
  demandParams.wagonCapacityL,
  demandParams.serviceRadiusM,
);
/** While true, recompute/rescore are no-ops so bulk changes (restore, demo, reset) recompute and save once. */
let suspended = false;

const panel = createPanel(demandParams, {
  onChange: recompute,
  onLoadDemo: () => void loadDemo(),
  onReset: resetPlan,
  onExport: exportPlan,
});

function areaFeatures(): AreaFeature[] {
  return [...areaLayers].map((layer) => layer.toGeoJSON() as AreaFeature);
}

function recompute(): void {
  if (suspended) return;
  const next = computeDemand(areaFeatures(), towers, demandParams);

  for (const id of demand.byId.keys()) buildingPaths.get(id)?.setStyle(BUILDING_STYLE);
  for (const building of next.buildings) {
    buildingPaths.get(building.id)?.setStyle(building.storeys.source === 'missing' ? FLAGGED_STYLE : AFFECTED_STYLE);
  }

  demand = next;
  rescoreTanks();
}

/** Tracks an affected-area polygon and keeps demand in sync with its edits. */
function registerAreaLayer(layer: L.Polygon): void {
  areaLayers.add(layer);
  layer.on('pm:edit', recompute);
  recompute();
}

// --- Water tanks: hand-placed markers with suitability scores ---

interface TankEntry {
  tank: Tank;
  marker: L.Marker;
  serviceCircle: L.Circle;
  result?: Suitability;
  /** The open popup's stats block, updated in place so the capacity input keeps focus. */
  stats?: HTMLElement;
}

/** Plain state for the tanks; `tankEntries.map((e) => e.tank)` is the serialisable list. */
const tankEntries: TankEntry[] = [];
let nextTankId = 1;
let scoringData: ScoringData | undefined;

function compactUnit(value: number): number {
  return value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
}

/** Short capacity label for the marker badge, e.g. 500 → "500", 1000 → "1k", 1500 → "1.5k". */
function formatCompactCapacity(litres: number): string {
  if (litres >= 1_000_000) return `${compactUnit(litres / 1_000_000)}M`;
  if (litres >= 1000) return `${compactUnit(litres / 1000)}k`;
  return `${Math.round(litres)}`;
}

function tankIcon(capacityLitres: number | undefined, result: Suitability | undefined): L.DivIcon {
  const band = result ? suitabilityBand(result) : 'pending';
  const capacity =
    capacityLitres !== undefined && Number.isFinite(capacityLitres) && capacityLitres > 0
      ? capacityLitres
      : DEFAULT_TANK_CAPACITY_L;
  return L.divIcon({
    className: `tank-marker tank-marker--${band}`,
    html: `<span>${formatCompactCapacity(capacity)}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -15],
  });
}

function renderTankStats(entry: TankEntry): void {
  const { result, stats } = entry;
  if (!stats) return;
  const capacity = `${capacityFormat.format(entry.tank.capacityLitres)} L`;
  if (!result) {
    stats.innerHTML = `<dl><dt>Capacity</dt><dd>${escapeHtml(capacity)}</dd></dl><div class="tank-pending">Scoring once map data has loaded…</div>`;
    return;
  }
  const assigned = assignment.byTank.get(entry.tank.id);
  const road = Number.isFinite(result.roadDistanceM) ? `${numberFormat.format(result.roadDistanceM)} m` : 'none found';
  stats.innerHTML = `
    <dl>
      <dt>Capacity</dt><dd>${escapeHtml(capacity)}</dd>
      <dt>Population served (${demandParams.serviceRadiusM} m)</dt><dd>${numberFormat.format(result.servedPopulation)}</dd>
      <dt>Nearest drivable road</dt><dd>${escapeHtml(road)}</dd>
      ${
        assigned
          ? `<dt>Assigned population</dt><dd>${numberFormat.format(assigned.population)}</dd>
      <dt>Assigned demand (L/day)</dt><dd>${numberFormat.format(assigned.demandLitres)}</dd>
      <dt>Refills / day</dt><dd>${assigned.refillsPerDay.toFixed(1)} (${Math.ceil(assigned.refillsPerDay)} rounded up)</dd>`
          : ''
      }
    </dl>
    ${
      result.warnings.length
        ? `<ul class="tank-warnings">${result.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
        : ''
    }`;
}

function buildTankPopup(entry: TankEntry): HTMLElement {
  const root = document.createElement('div');
  root.className = 'feature-popup tank-popup';
  root.innerHTML = `
    <h3>Water tank</h3>
    <div data-stats></div>
    <label>Capacity (L)<input type="number" min="1" step="any" value="${entry.tank.capacityLitres}" /></label>`;
  entry.stats = root.querySelector<HTMLElement>('[data-stats]')!;
  renderTankStats(entry);
  root.querySelector('input')!.addEventListener('input', (event) => {
    const value = (event.target as HTMLInputElement).valueAsNumber;
    if (!Number.isFinite(value) || value <= 0) return;
    entry.tank.capacityLitres = value;
    rescoreTanks();
  });
  return root;
}

/** Rescores every tank, reassigns towers to tanks, then refreshes popups, the dashboard and storage. */
function rescoreTanks(): void {
  if (suspended) return;
  for (const entry of tankEntries) {
    entry.serviceCircle.setRadius(demandParams.serviceRadiusM);
    entry.result = scoringData && scoreTank(entry.tank, towers, demand, scoringData, demandParams);
    entry.marker.setIcon(tankIcon(entry.tank.capacityLitres, entry.result));
  }

  const suitable = tankEntries.filter(({ result }) => result && !result.insideBuilding);
  assignment = computeAssignment(
    towers,
    demand,
    suitable.map(({ tank }) => tank),
    demandParams.wagonCapacityL,
    demandParams.serviceRadiusM,
  );
  for (const entry of tankEntries) renderTankStats(entry);

  panel.show({
    totals: demand.totals,
    tanks: {
      count: tankEntries.length,
      unsuitableCount: tankEntries.filter(({ result }) => result?.insideBuilding).length,
      suitableCapacityLitres: suitable.reduce((sum, { tank }) => sum + tank.capacityLitres, 0),
    },
    assignment,
  });
  savePlan({
    params: { ...demandParams },
    areas: areaFeatures(),
    tanks: tankEntries.map(({ tank }) => ({ ...tank })),
  });
}

/**
 * Tracks a tank marker and keeps its position, capacity and score in sync.
 * Pass `id` and `capacityLitres` when restoring a stored tank; an invalid capacity falls back to the default,
 * and an invalid or already used id gets a fresh one.
 */
function registerTankMarker(
  marker: L.Marker,
  { id, capacityLitres }: { id?: number; capacityLitres?: number } = {},
): void {
  const { lat, lng } = marker.getLatLng();
  const tankId =
    id !== undefined && Number.isInteger(id) && id > 0 && !tankEntries.some((entry) => entry.tank.id === id)
      ? id
      : nextTankId;
  nextTankId = Math.max(nextTankId, tankId + 1);
  const capacity =
    capacityLitres !== undefined && Number.isFinite(capacityLitres) && capacityLitres > 0
      ? capacityLitres
      : DEFAULT_TANK_CAPACITY_L;
  const entry: TankEntry = {
    tank: { id: tankId, lat, lng, capacityLitres: capacity },
    marker,
    serviceCircle: L.circle([lat, lng], {
      radius: demandParams.serviceRadiusM,
      color: '#0f766e',
      weight: 1.5,
      fillColor: '#14b8a6',
      fillOpacity: 0.1,
      interactive: false,
      pmIgnore: true,
    }),
  };
  tankEntries.push(entry);

  marker.bindPopup(() => buildTankPopup(entry));
  marker.on('popupopen', () => entry.serviceCircle.addTo(map));
  marker.on('popupclose', () => {
    entry.serviceCircle.remove();
    entry.stats = undefined;
  });
  marker.on('move', () => entry.serviceCircle.setLatLng(marker.getLatLng()));
  // Drag mode disables Leaflet dragging and fires only pm:dragend; edit mode uses Leaflet dragging and fires only dragend.
  marker.on('dragend pm:dragend', () => {
    const position = marker.getLatLng();
    entry.tank.lat = position.lat;
    entry.tank.lng = position.lng;
    rescoreTanks();
  });

  rescoreTanks();
}

function unregisterTankMarker(marker: L.Marker): void {
  const index = tankEntries.findIndex((entry) => entry.marker === marker);
  if (index === -1) return;
  tankEntries[index].serviceCircle.remove();
  tankEntries.splice(index, 1);
  rescoreTanks();
}

// --- Plan lifecycle: restore, demo, reset, export ---

interface PlanInput {
  params?: DemandParams;
  areas: AreaFeature[];
  tanks: Array<{ id?: number; lat: number; lng: number; capacityLitres?: number }>;
}

/** Replaces everything on the map with `plan`, recomputing and saving once at the end. */
function applyPlan(plan: PlanInput): void {
  suspended = true;
  try {
    for (const layer of areaLayers) layer.remove();
    areaLayers.clear();
    for (const { marker, serviceCircle } of tankEntries) {
      marker.remove();
      serviceCircle.remove();
    }
    tankEntries.length = 0;
    nextTankId = 1;

    if (plan.params) Object.assign(demandParams, plan.params);
    panel.syncParams();

    for (const area of plan.areas) {
      const layer = L.GeoJSON.geometryToLayer(area, { pane: 'affectedArea', ...AREA_PATH_STYLE } as L.GeoJSONOptions);
      registerAreaLayer(layer.addTo(map) as L.Polygon);
    }
    for (const { id, lat, lng, capacityLitres } of plan.tanks) {
      registerTankMarker(L.marker([lat, lng], { icon: tankIcon(capacityLitres, undefined) }).addTo(map), {
        id,
        capacityLitres,
      });
    }
  } finally {
    suspended = false;
  }
  recompute();
}

function resetPlan(): void {
  if (!confirm('Reset the plan? This removes all affected areas and tanks and restores default assumptions.')) return;
  applyPlan({ params: { ...DEFAULT_DEMAND_PARAMS }, areas: [], tanks: [] });
}

async function loadDemo(): Promise<void> {
  if (
    (areaLayers.size > 0 || tankEntries.length > 0) &&
    !confirm('Replace the current plan with the Hin Keng demo?')
  ) {
    return;
  }
  try {
    const demo = await fetchJson<GeoJSON.FeatureCollection>('demo_polygon.json');
    const areas = demo.features.filter(
      (feature): feature is AreaFeature =>
        feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon',
    );
    const tanks = demo.features.flatMap((feature) =>
      feature.geometry.type === 'Point'
        ? [{ lng: feature.geometry.coordinates[0], lat: feature.geometry.coordinates[1] }]
        : [],
    );
    applyPlan({ areas, tanks });
    map.fitBounds(L.geoJSON(areas).getBounds(), {
      paddingTopLeft: [40, 40],
      paddingBottomRight: [300, 40],
    });
  } catch (error) {
    console.error('Failed to load demo:', error);
    showNotice('The Hin Keng demo could not be loaded.');
  }
}

function exportPlan(kind: ExportKind): void {
  const input: ExportInput = {
    params: { ...demandParams },
    areas: areaFeatures(),
    towers,
    demand,
    assignment,
    tanks: tankEntries.map(({ tank, result }) => ({ tank, result })),
  };
  if (kind === 'geojson') downloadPlanGeoJson(input);
  else if (kind === 'buildings') downloadBuildingsCsv(input);
  else downloadTanksCsv(input);
}

map.on('pm:create', (event) => {
  if (event.layer instanceof L.Polygon) registerAreaLayer(event.layer);
  else if (event.layer instanceof L.Marker) registerTankMarker(event.layer);
});

// Polygon interiors only take pointer events in these modes, so building popups stay clickable otherwise.
map.on('pm:globaldragmodetoggled', (event) => map.getContainer().classList.toggle('pm-drag-mode', event.enabled));
map.on('pm:globalremovalmodetoggled', (event) =>
  map.getContainer().classList.toggle('pm-removal-mode', event.enabled),
);

map.on('pm:remove', (event) => {
  if (event.layer instanceof L.Marker) {
    unregisterTankMarker(event.layer);
  } else if (event.layer instanceof L.Polygon) {
    areaLayers.delete(event.layer);
    recompute();
  }
});

async function loadLocalDatasets(): Promise<void> {
  const [metadata, buildings, routes, roads] = await Promise.all([
    fetchJson<DatasetMetadata>('metadata.json'),
    fetchJson<GeoJSON.FeatureCollection<GeoJSON.MultiPolygon, BuildingProperties>>('buildings.geojson'),
    fetchJson<GeoJSON.FeatureCollection<GeoJSON.MultiLineString, PedestrianRouteProperties>>(
      'pedestrian-routes.geojson',
    ),
    fetchJson<GeoJSON.FeatureCollection<GeoJSON.MultiLineString, OsmRoadProperties>>('osm-roads.geojson'),
  ]);

  const vectorRenderer = L.canvas({ padding: 0.5 });

  const buildingLayer = L.geoJSON(buildings, {
    pmIgnore: true,
    style: { renderer: vectorRenderer, ...BUILDING_STYLE },
    onEachFeature(feature, layer) {
      const props = feature.properties;
      buildingPaths.set(props.BuildingID, layer as L.Path);
      layer.bindPopup(() => {
        const affected = demand.byId.get(props.BuildingID);
        return formatPopup(props.BuildingNameEN || props.BuildingNameTC || `Building ${props.BuildingID}`, [
          ['Chinese name', props.BuildingNameTC],
          ['Building ID', props.BuildingID],
          ['Block type', props.BuildingBlockType],
          ['Status', props.Status],
          ['Storeys (above / basement)', `${props.Storeys ?? '—'} / ${props.StoreysInBasement ?? '—'}`],
          ['Base / top height (m)', `${props.BaseHeight ?? '—'} / ${props.TopHeight ?? '—'}`],
          ['Footprint area in circle (m²)', props.ClippedAreaM2],
          ...(affected
            ? ([
                [
                  'Storeys used',
                  affected.storeys.source === 'missing'
                    ? 'unknown (flagged, counted as 0)'
                    : `${affected.storeys.count} (${affected.storeys.source})`,
                ],
                ['Population', numberFormat.format(affected.population)],
                ['Daily demand (L)', numberFormat.format(affected.demandLitres)],
              ] as Array<[string, unknown]>)
            : []),
        ]);
      });
    },
  }).addTo(map);

  towers = prepareTowers(buildings);
  scoringData = prepareScoringData(buildings, roads);
  recompute();

  const routeLayer = L.geoJSON(routes, {
    pmIgnore: true,
    style: {
      renderer: vectorRenderer,
      color: '#059669',
      weight: 1.5,
      opacity: 0.75,
    },
    onEachFeature(feature, layer) {
      const props = feature.properties;
      layer.bindPopup(
        formatPopup(
          props.AliasNameEN || props.StreetNameEN || `Route ${props.PedestrianRouteID}`,
          [
            ['Route ID', props.PedestrianRouteID],
            ['Street', props.StreetNameEN],
            ['Length in circle (m)', props.ClippedLengthM],
            ['Gradient', props.Gradient],
            ['Wheelchair access code', props.WheelchairAccess],
            ['Site / terminal ID', props.SiteID ?? props.TerminalID],
          ],
        ),
      );
    },
  }).addTo(map);

  const roadLayer = L.geoJSON(roads, {
    pmIgnore: true,
    style: {
      renderer: vectorRenderer,
      color: '#475569',
      weight: 1.5,
      opacity: 0.8,
    },
    onEachFeature(feature, layer) {
      const props = feature.properties;
      layer.bindPopup(
        formatPopup(props.name || `OSM way ${props.osm_id}`, [
          ['OSM ID', props.osm_id],
          ['Highway class', props.highway],
          ['Ref', props.ref],
          ['Access', props.access],
          ['Foot / bicycle', [props.foot, props.bicycle].filter(Boolean).join(' / ')],
          ['Lanes / maxspeed', [props.lanes, props.maxspeed].filter(Boolean).join(' / ')],
          ['Length in circle (m)', props.ClippedLengthM],
        ]),
      );
    },
  }).addTo(map);

  L.control
    .layers(
      undefined,
      {
        [`Buildings (${metadata.featureCounts.buildings})`]: buildingLayer,
        [`Pedestrian routes (${metadata.featureCounts.pedestrianRoutes})`]: routeLayer,
        [`OSM roads (${metadata.featureCounts.osmRoads})`]: roadLayer,
        'Study area (1 km)': studyCircle,
      },
      { collapsed: true },
    )
    .addTo(map);
}

const storedPlan = loadPlan();
try {
  applyPlan(storedPlan ?? { areas: [], tanks: [] });
} catch (error) {
  console.error('Stored plan could not be restored; starting empty:', error);
  applyPlan({ params: { ...DEFAULT_DEMAND_PARAMS }, areas: [], tanks: [] });
}

loadLocalDatasets().catch((error: unknown) => {
  console.error('Failed to load local datasets:', error);
  showNotice(
    "Local datasets could not be loaded. Run 'npm run preprocess' to generate public/data/ from the supplied archives and OpenStreetMap.",
  );
});
