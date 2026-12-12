import { booleanPointInPolygon, pointOnFeature } from '@turf/turf';
import { METRES_PER_STOREY, type DemandParams } from './config';
import type { BuildingProperties } from './types';

export type BuildingFeature = GeoJSON.Feature<GeoJSON.MultiPolygon, BuildingProperties>;
export type AreaFeature = GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;

export type StoreySource = 'recorded' | 'estimated' | 'missing';

export interface Storeys {
  count: number;
  source: StoreySource;
}

/** A residential tower with its precomputed point inside the footprint. */
export interface Tower {
  id: number;
  properties: BuildingProperties;
  point: GeoJSON.Feature<GeoJSON.Point>;
}

export interface TowerDemand {
  id: number;
  storeys: Storeys;
  population: number;
  demandLitres: number;
}

export interface DemandTotals {
  buildingCount: number;
  flaggedCount: number;
  population: number;
  demandLitres: number;
}

export interface DemandResult {
  buildings: TowerDemand[];
  byId: Map<number, TowerDemand>;
  totals: DemandTotals;
}

const isFiniteNumber = (value: number | null | undefined): value is number => Number.isFinite(value);

export function resolveStoreys(
  props: Pick<BuildingProperties, 'Storeys' | 'BaseHeight' | 'TopHeight'>,
  metresPerStorey: number = METRES_PER_STOREY,
): Storeys {
  const { Storeys: recorded, BaseHeight: base, TopHeight: top } = props;
  if (isFiniteNumber(recorded) && recorded > 0) {
    return { count: recorded, source: 'recorded' };
  }
  if (isFiniteNumber(base) && isFiniteNumber(top)) {
    const estimate = Math.round((top - base) / metresPerStorey);
    return { count: Math.max(1, estimate), source: 'estimated' };
  }
  return { count: 0, source: 'missing' };
}

/** Run once after loading: only towers can be affected, so only they get a point. */
export function prepareTowers(buildings: GeoJSON.FeatureCollection<GeoJSON.MultiPolygon, BuildingProperties>): Tower[] {
  return buildings.features
    .filter((feature) => feature.properties.BuildingBlockType === 'Tower')
    .map((feature) => ({
      id: feature.properties.BuildingID,
      properties: feature.properties,
      point: pointOnFeature(feature),
    }));
}

export function computeDemand(areas: AreaFeature[], towers: Tower[], params: DemandParams): DemandResult {
  const buildings: TowerDemand[] = [];
  const totals: DemandTotals = { buildingCount: 0, flaggedCount: 0, population: 0, demandLitres: 0 };

  for (const tower of towers) {
    if (!areas.some((area) => booleanPointInPolygon(tower.point, area))) continue;

    const storeys = resolveStoreys(tower.properties);
    const population = storeys.count * params.flatsPerStorey * params.personsPerFlat;
    const demandLitres = population * params.litresPerPersonPerDay;
    buildings.push({ id: tower.id, storeys, population, demandLitres });

    totals.buildingCount += 1;
    if (storeys.source === 'missing') totals.flaggedCount += 1;
    totals.population += population;
    totals.demandLitres += demandLitres;
  }

  return { buildings, byId: new Map(buildings.map((b) => [b.id, b])), totals };
}
