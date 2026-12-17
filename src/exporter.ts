import type { AssignmentResult, TankAssignment } from './assignment';
import type { DemandParams } from './config';
import type { AreaFeature, DemandResult, Tower } from './demand';
import type { Suitability, Tank } from './suitability';

export interface ExportInput {
  params: DemandParams;
  areas: AreaFeature[];
  towers: Tower[];
  demand: DemandResult;
  assignment: AssignmentResult;
  /** `result` is undefined until the map data has loaded. */
  tanks: Array<{ tank: Tank; result?: Suitability }>;
}

const NO_ASSIGNMENT: TankAssignment = { population: 0, demandLitres: 0, refillsPerDay: 0 };
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Per-tank values shared by the GeoJSON and CSV exports. */
function tankRow({ tank, result }: ExportInput['tanks'][number], assignment: AssignmentResult) {
  const assigned = assignment.byTank.get(tank.id) ?? NO_ASSIGNMENT;
  return {
    id: tank.id,
    lat: tank.lat,
    lng: tank.lng,
    capacityLitres: tank.capacityLitres,
    score: result?.score ?? null,
    insideBuilding: result?.insideBuilding ?? null,
    servedPopulation: result?.servedPopulation ?? null,
    roadDistanceM: result && Number.isFinite(result.roadDistanceM) ? round2(result.roadDistanceM) : null,
    assignedPopulation: assigned.population,
    assignedDemandLitres: assigned.demandLitres,
    refillsPerDay: round2(assigned.refillsPerDay),
    warnings: result?.warnings ?? [],
  };
}

export function buildPlanGeoJson(input: ExportInput): GeoJSON.FeatureCollection & { metadata: object } {
  const { demand, assignment } = input;
  return {
    type: 'FeatureCollection',
    metadata: {
      generatedAt: new Date().toISOString(),
      parameters: input.params,
      summary: {
        affectedBuildings: demand.totals.buildingCount,
        flaggedBuildings: demand.totals.flaggedCount,
        population: demand.totals.population,
        demandLitresPerDay: demand.totals.demandLitres,
        coveredPopulation: assignment.coveredPopulation,
        uncoveredPopulation: assignment.uncoveredPopulation,
        coveragePercent: round2(assignment.coveragePercent),
        totalRefillsPerDay: assignment.totalRefillsPerDay,
        wagonTripsPerDay: assignment.wagonTripsPerDay,
      },
    },
    features: [
      ...input.areas.map(
        (area): GeoJSON.Feature => ({ type: 'Feature', properties: { kind: 'affectedArea' }, geometry: area.geometry }),
      ),
      ...input.tanks.map((entry): GeoJSON.Feature => {
        const { lat, lng, ...properties } = tankRow(entry, assignment);
        return {
          type: 'Feature',
          properties: { kind: 'tank', ...properties },
          geometry: { type: 'Point', coordinates: [lng, lat] },
        };
      }),
    ],
  };
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: Array<Array<string | number | boolean | null | undefined>>): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function buildBuildingsCsv({ towers, demand, assignment }: ExportInput): string {
  const towerById = new Map(towers.map((tower) => [tower.id, tower]));
  return toCsv([
    [
      'BuildingID',
      'BuildingNameEN',
      'BuildingNameTC',
      'Storeys',
      'StoreysSource',
      'Population',
      'DemandLitresPerDay',
      'Covered',
      'AssignedTankID',
    ],
    ...demand.buildings.map((building) => {
      const props = towerById.get(building.id)?.properties;
      const tankId = assignment.towerTank.get(building.id);
      return [
        building.id,
        props?.BuildingNameEN,
        props?.BuildingNameTC,
        building.storeys.count,
        building.storeys.source,
        building.population,
        building.demandLitres,
        tankId === undefined ? 'no' : 'yes',
        tankId,
      ];
    }),
  ]);
}

export function buildTanksCsv(input: ExportInput): string {
  return toCsv([
    [
      'TankID',
      'Lat',
      'Lng',
      'CapacityLitres',
      'Score',
      `ServedPopulation${input.params.serviceRadiusM}m`,
      'RoadDistanceM',
      'AssignedPopulation',
      'AssignedDemandLitresPerDay',
      'RefillsPerDay',
      'Warnings',
    ],
    ...input.tanks.map((entry) => {
      const row = tankRow(entry, input.assignment);
      return [
        row.id,
        row.lat,
        row.lng,
        row.capacityLitres,
        row.score,
        row.servedPopulation,
        row.roadDistanceM,
        row.assignedPopulation,
        row.assignedDemandLitres,
        row.refillsPerDay,
        row.warnings.join('; '),
      ];
    }),
  ]);
}

function download(fileName: string, mimeType: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function downloadPlanGeoJson(input: ExportInput): void {
  download('plan.geojson', 'application/geo+json', JSON.stringify(buildPlanGeoJson(input), null, 2));
}

/** The leading BOM makes Excel read the file as UTF-8, so Chinese names display correctly. */
export function downloadBuildingsCsv(input: ExportInput): void {
  download('affected-buildings.csv', 'text/csv;charset=utf-8', `\uFEFF${buildBuildingsCsv(input)}`);
}

export function downloadTanksCsv(input: ExportInput): void {
  download('tanks.csv', 'text/csv;charset=utf-8', `\uFEFF${buildTanksCsv(input)}`);
}
