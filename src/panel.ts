import type { AssignmentResult } from './assignment';
import type { DemandParams } from './config';
import type { DemandTotals } from './demand';

export type ExportKind = 'geojson' | 'buildings' | 'tanks';

export interface TankSummary {
  count: number;
  /** Tanks inside a building footprint; they are excluded from coverage and capacity. */
  unsuitableCount: number;
  suitableCapacityLitres: number;
}

export interface Dashboard {
  totals: DemandTotals;
  tanks: TankSummary;
  assignment: AssignmentResult;
}

export interface PanelHandlers {
  onChange(): void;
  onLoadDemo(): void;
  onReset(): void;
  onExport(kind: ExportKind): void;
}

export interface Panel {
  show(dashboard: Dashboard): void;
  /** Copies the current parameter values into the inputs, e.g. after a restore or reset. */
  syncParams(): void;
}

const PARAM_FIELDS: Array<{ key: keyof DemandParams; label: string; positive?: boolean }> = [
  { key: 'flatsPerStorey', label: 'Flats per storey' },
  { key: 'personsPerFlat', label: 'Persons per flat' },
  { key: 'litresPerPersonPerDay', label: 'Litres / person / day' },
  { key: 'wagonCapacityL', label: 'Wagon capacity (L)', positive: true },
  { key: 'serviceRadiusM', label: 'Service range (m)', positive: true },
];

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** Builds the side panel. `params` is mutated in place and `onChange` fires after each valid edit. */
export function createPanel(params: DemandParams, handlers: PanelHandlers): Panel {
  const root = document.createElement('aside');
  root.className = 'side-panel';
  root.innerHTML = `
    <h2>Affected area</h2>
    <p class="hint">Draw polygons with the map toolbar. Residential towers whose centre lies inside are counted.</p>
    <div class="actions">
      <button type="button" data-action="demo">Load demo</button>
      <button type="button" data-action="reset">Reset</button>
    </div>
    <fieldset>
      <legend>Assumptions</legend>
      ${PARAM_FIELDS.map(
        ({ key, label, positive }) =>
          `<label>${label}<input type="number" min="${positive ? 1 : 0}" step="any" data-param="${key}" value="${params[key]}" /></label>`,
      ).join('')}
    </fieldset>
    <dl class="totals">
      <dt>Affected buildings</dt><dd data-stat="buildingCount">0</dd>
      <dt class="flagged">Flagged (storeys missing)</dt><dd data-stat="flaggedCount">0</dd>
      <dt>Population</dt><dd data-stat="population">0</dd>
      <dt>Daily demand (L)</dt><dd data-stat="demandLitres">0</dd>
    </dl>
    <h3>Tanks</h3>
    <dl class="totals">
      <dt>Tanks</dt><dd data-stat="tankCount">0</dd>
      <dt class="flagged">Unsuitable (inside building)</dt><dd data-stat="unsuitableCount">0</dd>
      <dt>Suitable capacity (L)</dt><dd data-stat="capacityLitres">0</dd>
    </dl>
    <h3 data-stat="coverageHeading">Coverage (within ${params.serviceRadiusM} m of a suitable tank)</h3>
    <dl class="totals">
      <dt>Population covered</dt><dd data-stat="coveragePercent">0%</dd>
      <dt>Covered population</dt><dd data-stat="coveredPopulation">0</dd>
      <dt>Uncovered population</dt><dd data-stat="uncoveredPopulation">0</dd>
      <dt>Refills / day (total)</dt><dd data-stat="totalRefillsPerDay">0</dd>
      <dt>Wagon trips / day</dt><dd data-stat="wagonTripsPerDay">0</dd>
    </dl>
    <div class="actions">
      <button type="button" data-export="geojson">plan.geojson</button>
      <button type="button" data-export="buildings">buildings.csv</button>
      <button type="button" data-export="tanks">tanks.csv</button>
    </div>
  `;
  document.body.appendChild(root);
  // Keep map interactions from firing under the panel.
  root.addEventListener('mousedown', (event) => event.stopPropagation());
  root.addEventListener('wheel', (event) => event.stopPropagation());

  const inputs = [...root.querySelectorAll<HTMLInputElement>('input[data-param]')];
  inputs.forEach((input) => {
    const field = PARAM_FIELDS.find(({ key }) => key === input.dataset.param)!;
    input.addEventListener('input', () => {
      const value = input.valueAsNumber;
      if (!Number.isFinite(value) || value < 0 || (field.positive && value === 0)) return;
      params[field.key] = value;
      handlers.onChange();
    });
  });

  root.querySelector('[data-action="demo"]')!.addEventListener('click', handlers.onLoadDemo);
  root.querySelector('[data-action="reset"]')!.addEventListener('click', handlers.onReset);
  root.querySelectorAll<HTMLButtonElement>('button[data-export]').forEach((button) => {
    button.addEventListener('click', () => handlers.onExport(button.dataset.export as ExportKind));
  });

  const setStat = (key: string, text: string): void => {
    root.querySelector<HTMLElement>(`[data-stat="${key}"]`)!.textContent = text;
  };

  return {
    show({ totals, tanks, assignment }) {
      setStat('buildingCount', number.format(totals.buildingCount));
      setStat('flaggedCount', number.format(totals.flaggedCount));
      setStat('population', number.format(totals.population));
      setStat('demandLitres', number.format(totals.demandLitres));
      setStat('tankCount', number.format(tanks.count));
      setStat('unsuitableCount', number.format(tanks.unsuitableCount));
      setStat('capacityLitres', number.format(tanks.suitableCapacityLitres));
      setStat('coveragePercent', `${assignment.coveragePercent.toFixed(1)}%`);
      setStat('coveredPopulation', number.format(assignment.coveredPopulation));
      setStat('uncoveredPopulation', number.format(assignment.uncoveredPopulation));
      setStat('totalRefillsPerDay', number.format(assignment.totalRefillsPerDay));
      setStat('wagonTripsPerDay', number.format(assignment.wagonTripsPerDay));
      setStat('coverageHeading', `Coverage (within ${params.serviceRadiusM} m of a suitable tank)`);
    },
    syncParams() {
      for (const input of inputs) input.value = String(params[input.dataset.param as keyof DemandParams]);
    },
  };
}
