import { bbox, booleanPointInPolygon, distance, pointToLineDistance } from '@turf/turf';
import type { DemandParams } from './config';
import type { BuildingFeature, DemandResult, Tower } from './demand';
import type { OsmRoadProperties } from './types';

export interface Tank {
  id: number;
  lat: number;
  lng: number;
  capacityLitres: number;
}

export type RoadFeature = GeoJSON.Feature<GeoJSON.LineString, OsmRoadProperties>;

/** Static map data used for scoring; build once after loading with {@link prepareScoringData}. */
export interface ScoringData {
  buildings: Array<{ bbox: GeoJSON.BBox; feature: BuildingFeature }>;
  roads: RoadFeature[];
}

export interface Suitability {
  /** 0–100, integer. */
  score: number;
  insideBuilding: boolean;
  /** Straight-line distance to the nearest drivable road; Infinity when there is none. */
  roadDistanceM: number;
  /** Population of affected towers within {@link SERVICE_RADIUS_M}. */
  servedPopulation: number;
  warnings: string[];
}

export type SuitabilityBand = 'good' | 'fair' | 'poor';

export const SERVICE_RADIUS_M = 100;
const ROAD_FULL_ACCESS_M = 30;
const ROAD_NO_ACCESS_M = 100;
const ACCESS_MAX = 40;
const DEMAND_MAX = 60;

const DRIVABLE_HIGHWAYS = new Set(
  ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].flatMap((h) => [h, `${h}_link`]).concat([
    'unclassified',
    'residential',
    'service',
    'living_street',
  ]),
);
const BLOCKED_ACCESS = new Set(['no', 'private']);

/** Keeps drivable roads only and flattens MultiLineStrings into LineStrings. */
export function prepareDrivableRoads(
  roads: GeoJSON.FeatureCollection<GeoJSON.MultiLineString, OsmRoadProperties>,
): RoadFeature[] {
  return roads.features
    .filter(({ properties }) => DRIVABLE_HIGHWAYS.has(properties.highway) && !BLOCKED_ACCESS.has(properties.access ?? ''))
    .flatMap((feature) =>
      feature.geometry.coordinates.map(
        (coordinates): RoadFeature => ({
          type: 'Feature',
          properties: feature.properties,
          geometry: { type: 'LineString', coordinates },
        }),
      ),
    );
}

export function prepareScoringData(
  buildings: GeoJSON.FeatureCollection<GeoJSON.MultiPolygon, BuildingFeature['properties']>,
  roads: GeoJSON.FeatureCollection<GeoJSON.MultiLineString, OsmRoadProperties>,
): ScoringData {
  return {
    buildings: buildings.features.map((feature) => ({ bbox: bbox(feature), feature })),
    roads: prepareDrivableRoads(roads),
  };
}

export function suitabilityBand(result: Suitability): SuitabilityBand {
  if (result.insideBuilding || result.score < 40) return 'poor';
  return result.score >= 70 ? 'good' : 'fair';
}

function isInsideBuilding(point: GeoJSON.Feature<GeoJSON.Point>, data: ScoringData): boolean {
  const [x, y] = point.geometry.coordinates;
  return data.buildings.some(
    ({ bbox: [minX, minY, maxX, maxY], feature }) =>
      x >= minX && x <= maxX && y >= minY && y <= maxY && booleanPointInPolygon(point, feature),
  );
}

function nearestRoadDistanceM(point: GeoJSON.Feature<GeoJSON.Point>, roads: RoadFeature[]): number {
  let nearest = Infinity;
  for (const road of roads) {
    nearest = Math.min(nearest, pointToLineDistance(point, road, { units: 'meters' }));
  }
  return nearest;
}

function accessScore(roadDistanceM: number): number {
  if (roadDistanceM <= ROAD_FULL_ACCESS_M) return ACCESS_MAX;
  if (roadDistanceM >= ROAD_NO_ACCESS_M) return 0;
  return (ACCESS_MAX * (ROAD_NO_ACCESS_M - roadDistanceM)) / (ROAD_NO_ACCESS_M - ROAD_FULL_ACCESS_M);
}

function demandScore(servedPopulation: number, capacityLitres: number, litresPerPersonPerDay: number): number {
  const peopleOneFillServes = capacityLitres / litresPerPersonPerDay;
  // A zero per-person demand makes the tank effectively unlimited: any nearby population is fully served.
  const fill = Number.isFinite(peopleOneFillServes)
    ? Math.min(1, servedPopulation / peopleOneFillServes)
    : servedPopulation > 0
      ? 1
      : 0;
  return DEMAND_MAX * fill;
}

export function scoreTank(
  tank: Tank,
  towers: Tower[],
  demand: DemandResult,
  data: ScoringData,
  params: Pick<DemandParams, 'litresPerPersonPerDay'>,
): Suitability {
  const point: GeoJSON.Feature<GeoJSON.Point> = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: [tank.lng, tank.lat] },
  };

  const insideBuilding = isInsideBuilding(point, data);
  const roadDistanceM = nearestRoadDistanceM(point, data.roads);

  let servedPopulation = 0;
  for (const tower of towers) {
    const affected = demand.byId.get(tower.id);
    if (affected && distance(point, tower.point, { units: 'meters' }) <= SERVICE_RADIUS_M) {
      servedPopulation += affected.population;
    }
  }

  const warnings: string[] = [];
  if (insideBuilding) warnings.push('Inside a building footprint');
  if (roadDistanceM > ROAD_FULL_ACCESS_M) {
    warnings.push(
      Number.isFinite(roadDistanceM)
        ? `Nearest drivable road is ${Math.round(roadDistanceM)} m away (over ${ROAD_FULL_ACCESS_M} m)`
        : 'No drivable road found',
    );
  }
  if (servedPopulation === 0) warnings.push(`No affected population within ${SERVICE_RADIUS_M} m`);

  const score = insideBuilding
    ? 0
    : Math.round(accessScore(roadDistanceM) + demandScore(servedPopulation, tank.capacityLitres, params.litresPerPersonPerDay));

  return { score, insideBuilding, roadDistanceM, servedPopulation, warnings };
}
