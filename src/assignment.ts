import { distance } from '@turf/turf';
import type { DemandResult, Tower } from './demand';
import { SERVICE_RADIUS_M, type Tank } from './suitability';

export interface TankAssignment {
  population: number;
  demandLitres: number;
  /** Assigned demand divided by tank capacity (fractional). */
  refillsPerDay: number;
}

export interface AssignmentResult {
  /** Affected tower id -> id of the nearest suitable tank within the service radius. Uncovered towers are absent. */
  towerTank: Map<number, number>;
  /** One entry per suitable tank passed in, including tanks that serve nobody. */
  byTank: Map<number, TankAssignment>;
  coveredPopulation: number;
  uncoveredPopulation: number;
  /** 0–100; 0 when there is no affected population. */
  coveragePercent: number;
  coveredDemandLitres: number;
  /** Sum of per-tank refills, each rounded up. */
  totalRefillsPerDay: number;
  /** Water-wagon trips needed to move the covered demand, rounded up. */
  wagonTripsPerDay: number;
}

/**
 * Assigns each affected tower to its nearest suitable tank within {@link SERVICE_RADIUS_M} (ties go to the
 * earlier tank), so no population is counted twice. `suitableTanks` must already exclude unsuitable tanks.
 */
export function computeAssignment(
  towers: Tower[],
  demand: DemandResult,
  suitableTanks: Tank[],
  wagonCapacityL: number,
): AssignmentResult {
  const tankPoints = suitableTanks.map((tank): [Tank, GeoJSON.Feature<GeoJSON.Point>] => [
    tank,
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [tank.lng, tank.lat] } },
  ]);
  const byTank = new Map<number, TankAssignment>(
    suitableTanks.map((tank) => [tank.id, { population: 0, demandLitres: 0, refillsPerDay: 0 }]),
  );
  const towerTank = new Map<number, number>();
  let coveredPopulation = 0;
  let coveredDemandLitres = 0;

  for (const tower of towers) {
    const affected = demand.byId.get(tower.id);
    if (!affected) continue;

    let nearest: Tank | undefined;
    let nearestM = Infinity;
    for (const [tank, point] of tankPoints) {
      const metres = distance(point, tower.point, { units: 'meters' });
      if (metres <= SERVICE_RADIUS_M && metres < nearestM) {
        nearest = tank;
        nearestM = metres;
      }
    }
    if (!nearest) continue;

    towerTank.set(tower.id, nearest.id);
    const assignment = byTank.get(nearest.id)!;
    assignment.population += affected.population;
    assignment.demandLitres += affected.demandLitres;
    coveredPopulation += affected.population;
    coveredDemandLitres += affected.demandLitres;
  }

  let totalRefillsPerDay = 0;
  for (const tank of suitableTanks) {
    const assignment = byTank.get(tank.id)!;
    assignment.refillsPerDay = assignment.demandLitres / tank.capacityLitres;
    totalRefillsPerDay += Math.ceil(assignment.refillsPerDay);
  }

  const totalPopulation = demand.totals.population;
  return {
    towerTank,
    byTank,
    coveredPopulation,
    uncoveredPopulation: totalPopulation - coveredPopulation,
    coveragePercent: totalPopulation > 0 ? (coveredPopulation / totalPopulation) * 100 : 0,
    coveredDemandLitres,
    totalRefillsPerDay,
    wagonTripsPerDay: Math.ceil(coveredDemandLitres / wagonCapacityL),
  };
}
