export interface DatasetMetadata {
  generatedAt: string;
  center: { lat: number; lng: number };
  radiusMeters: number;
  crs: string;
  coordinatePrecision: number;
  sources: {
    buildings: {
      name: string;
      archive: string;
      dataset: string;
      layer: string;
      filter: string;
      sourceCrs: string;
    };
    pedestrianRoutes: {
      name: string;
      archive: string;
      dataset: string;
      layer: string;
      filter: string;
      sourceCrs: string;
    };
    osmRoads: {
      name: string;
      attribution: string;
      license: string;
      endpoint: string;
      timestampOsmBase: string | null;
    };
  };
  featureCounts: {
    buildings: number;
    pedestrianRoutes: number;
    osmRoads: number;
  };
}

export interface BuildingProperties {
  BuildingID: number;
  BuildingCSUID: string;
  GeoRefNo: string;
  BuildingBlockType: string;
  Status: string;
  BuildingNameEN: string | null;
  BuildingNameTC: string | null;
  BaseHeight: number | null;
  TopHeight: number | null;
  Storeys: number | null;
  StoreysInBasement: number | null;
  Shape_Area: number;
  ClippedAreaM2: number;
}

export interface PedestrianRouteProperties {
  PedestrianRouteID: number;
  Location: number;
  FeatureType: number;
  AliasNameEN: string | null;
  AliasNameTC: string | null;
  StreetNameEN: string | null;
  StreetNameTC: string | null;
  Gradient: number;
  Direction: number;
  WeatherProof: number;
  WheelchairAccess: number;
  WheelchairBarrier: number;
  CrossingFeature: number | null;
  ObstaclesType: number | null;
  ST_CODE: number | null;
  FloorID: number | null;
  BuildingID_1: number | null;
  BuildingID_2: number | null;
  SiteID: number | null;
  TerminalID: number | null;
  AccessTimeID: number | null;
  Shape_Length: number;
  ClippedLengthM: number;
}

export interface OsmRoadProperties {
  osm_id: string;
  osm_type: 'way';
  attribution: string;
  highway: string;
  name?: string;
  'name:en'?: string;
  'name:zh'?: string;
  ref?: string;
  access?: string;
  foot?: string;
  bicycle?: string;
  motor_vehicle?: string;
  oneway?: string;
  lanes?: string;
  maxspeed?: string;
  surface?: string;
  bridge?: string;
  tunnel?: string;
  layer?: string;
  is_closed: boolean;
  ClippedLengthM: number;
}
