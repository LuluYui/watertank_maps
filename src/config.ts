export const STUDY_CENTER = { lat: 22.3649590, lng: 114.1736230 } as const;
export const STUDY_RADIUS_M = 1000;
export const INITIAL_ZOOM = 17;

/** Storey estimate when a building has heights but no recorded storey count. */
export const METRES_PER_STOREY = 3;

export const DEFAULT_TANK_CAPACITY_L = 1000;
export const DEFAULT_SERVICE_RADIUS_M = 100;

export interface DemandParams {
  flatsPerStorey: number;
  personsPerFlat: number;
  litresPerPersonPerDay: number;
  /** Capacity of one water-wagon trip; must be positive. */
  wagonCapacityL: number;
  /** Straight-line range around each tank for population service and assignment; must be positive. */
  serviceRadiusM: number;
}

export const DEFAULT_DEMAND_PARAMS: DemandParams = {
  flatsPerStorey: 8,
  personsPerFlat: 3,
  litresPerPersonPerDay: 10,
  wagonCapacityL: 9000,
  serviceRadiusM: DEFAULT_SERVICE_RADIUS_M,
};
