import { DEFAULT_DEMAND_PARAMS, type DemandParams } from './config';
import type { AreaFeature } from './demand';
import type { Tank } from './suitability';

const STORAGE_KEY = 'watertank-mission-planner:plan';
const STORAGE_VERSION = 1;

export interface StoredPlan {
  params: DemandParams;
  areas: AreaFeature[];
  tanks: Tank[];
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPosition = (value: unknown): boolean =>
  Array.isArray(value) && value.length >= 2 && isNumber(value[0]) && isNumber(value[1]);
const isRing = (value: unknown): boolean => Array.isArray(value) && value.length >= 4 && value.every(isPosition);
const isPolygon = (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(isRing);

function isArea(value: unknown): value is AreaFeature {
  const geometry = (value as AreaFeature | null)?.geometry;
  if (!geometry) return false;
  if (geometry.type === 'Polygon') return isPolygon(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') {
    return Array.isArray(geometry.coordinates) && geometry.coordinates.length > 0 && geometry.coordinates.every(isPolygon);
  }
  return false;
}

type StoredParams = Omit<DemandParams, 'serviceRadiusM'> & { serviceRadiusM?: number };

function isParams(value: unknown): value is StoredParams {
  const params = value as Record<keyof DemandParams, unknown> | null;
  return (
    !!params &&
    isNumber(params.flatsPerStorey) &&
    params.flatsPerStorey >= 0 &&
    isNumber(params.personsPerFlat) &&
    params.personsPerFlat >= 0 &&
    isNumber(params.litresPerPersonPerDay) &&
    params.litresPerPersonPerDay >= 0 &&
    isNumber(params.wagonCapacityL) &&
    params.wagonCapacityL > 0 &&
    // Version-1 plans saved before the service range was editable omit it; default those to 100 m.
    (params.serviceRadiusM === undefined ||
      (isNumber(params.serviceRadiusM) && params.serviceRadiusM > 0))
  );
}

function isTank(value: unknown): value is Tank {
  const tank = value as Record<keyof Tank, unknown> | null;
  return (
    !!tank &&
    Number.isInteger(tank.id) &&
    isNumber(tank.lat) &&
    isNumber(tank.lng) &&
    isNumber(tank.capacityLitres) &&
    tank.capacityLitres > 0
  );
}

/** Returns the stored plan, or undefined when nothing usable is stored. Corrupt or incompatible data is cleared. */
export function loadPlan(): StoredPlan | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return undefined;
    const data = JSON.parse(raw) as { version?: unknown; params?: unknown; areas?: unknown; tanks?: unknown } | null;
    if (
      data?.version === STORAGE_VERSION &&
      isParams(data.params) &&
      Array.isArray(data.areas) &&
      data.areas.every(isArea) &&
      Array.isArray(data.tanks) &&
      data.tanks.every(isTank)
    ) {
      return {
        params: {
          ...data.params,
          serviceRadiusM: data.params.serviceRadiusM ?? DEFAULT_DEMAND_PARAMS.serviceRadiusM,
        },
        areas: data.areas,
        tanks: data.tanks,
      };
    }
  } catch {
    // Unreadable storage or invalid JSON: fall through and discard it.
  }
  clearPlan();
  return undefined;
}

const sameAsDefaults = (params: DemandParams): boolean =>
  (Object.keys(DEFAULT_DEMAND_PARAMS) as Array<keyof DemandParams>).every(
    (key) => params[key] === DEFAULT_DEMAND_PARAMS[key],
  );

/** An empty plan with default parameters removes the entry instead of storing it. Storage failures are ignored. */
export function savePlan(plan: StoredPlan): void {
  try {
    if (plan.areas.length === 0 && plan.tanks.length === 0 && sameAsDefaults(plan.params)) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, ...plan }));
    }
  } catch {
    // Quota exceeded or storage disabled: the plan just won't survive a reload.
  }
}

export function clearPlan(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage disabled.
  }
}
