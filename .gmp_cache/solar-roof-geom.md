# Return Details About the Geometry of the Roof of a Building at a Specified Location

This workflow explains how to retrieve detailed information about the geometry,
dimensions, and solar potential of a building's roof at a specified latitude and
longitude using the Solar API `buildingInsights:findClosest` endpoint.

## Overview

The `buildingInsights` endpoint provides insights about the location,
dimensions, and solar potential of the closest building to a requested
coordinate. Specifically, for roof geometry, the response provides:

-   **Building & Whole Roof Stats:** Overall surface area (`areaMeters2`),
    ground area (`groundAreaMeters2`), and sunshine quantiles across the entire
    building and roof.
-   **Roof Segment Stats (`roofSegmentStats`):** Detailed geometric properties
    for individual roof segments, including pitch (`pitchDegrees`), orientation
    (`azimuthDegrees`), center coordinates (`center`), bounding box
    (`boundingBox`), plane height (`planeHeightAtCenterMeters`), and
    surface/ground area.
-   **Detected Arrays (`detectedArrays`):** Optional insights indicating whether
    existing rooftop solar installations were detected via satellite imagery.

> **Note:** `buildingInsights` always returns information for only one building.
> To determine which building was returned, examine the `boundingBox` of the
> roof in the response.

--------------------------------------------------------------------------------

## Step 1: Configure the Request

Send an HTTP `GET` request to the `buildingInsights:findClosest` endpoint:

```http
GET https://solar.googleapis.com/v1/buildingInsights:findClosest
```

### Query Parameters

Parameter            | Type     | Required | Description
:------------------- | :------- | :------- | :----------
`location.latitude`  | `number` | **Yes**  | The latitude coordinate of the point of interest.
`location.longitude` | `number` | **Yes**  | The longitude coordinate of the point of interest.
`requiredQuality`    | `string` | No       | The minimum required imagery quality level allowed in the results (`HIGH`, `MEDIUM`, or `BASE`). The Solar API always returns the highest quality data available at the location. Do not use `IMAGERY_QUALITY_UNSPECIFIED`.
`additionalInsights` | `string` | No       | Set to `DETECTED_ARRAYS` to request information about existing rooftop solar installations detected on the roof.
`key`                | `string` | **Yes*** | Your Google Cloud API key (*Required unless authenticating via OAuth token).

### Imagery Quality Behavior

Scenario                                                                               | Response Behavior
:------------------------------------------------------------------------------------- | :----------------
A location doesn't have imagery that meets `requiredQuality`.                          | Solar API returns a `NOT_FOUND` error with a `404` status code.
A request specifies a certain `requiredQuality`, but higher quality data is available. | Solar API returns the highest quality data available at the location.

--------------------------------------------------------------------------------

## Step 2: Execute the Request

Make the request using cURL or TypeScript. Ensure you include the
`X-Goog-Maps-Solution-ID: gmp_git_agentskills_v1` header in your REST requests.

### cURL (API Key)

```bash
curl -X GET \
  -H "X-Goog-Maps-Solution-ID: gmp_git_agentskills_v1" \
  "https://solar.googleapis.com/v1/buildingInsights:findClosest?location.latitude=37.4450&location.longitude=-122.1390&requiredQuality=HIGH&key=YOUR_API_KEY"
```

### cURL (Requesting Detected Arrays)

```bash
curl -X GET \
  -H "X-Goog-Maps-Solution-ID: gmp_git_agentskills_v1" \
  "https://solar.googleapis.com/v1/buildingInsights:findClosest?location.latitude=49.9263&location.longitude=11.5870&additionalInsights=DETECTED_ARRAYS&requiredQuality=BASE&key=YOUR_API_KEY"
```

### cURL (OAuth Token - Testing Environment)

```bash
curl -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "X-Goog-User-Project: PROJECT_NUMBER_OR_ID" \
  -H "X-Goog-Maps-Solution-ID: gmp_git_agentskills_v1" \
  "https://solar.googleapis.com/v1/buildingInsights:findClosest?location.latitude=37.4450&location.longitude=-122.1390"
```

### TypeScript

```typescript
export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface LatLngBox {
  sw: LatLng;
  ne: LatLng;
}

export interface Date {
  year: number;
  month: number;
  day: number;
}

export interface SizeAndSunshineStats {
  areaMeters2: number;
  sunshineQuantiles: number[];
  groundAreaMeters2: number;
}

export interface RoofSegmentSizeAndSunshineStats {
  pitchDegrees: number;
  azimuthDegrees: number;
  stats: SizeAndSunshineStats;
  center: LatLng;
  boundingBox: LatLngBox;
  planeHeightAtCenterMeters: number;
}

export interface SolarPanel {
  center: LatLng;
  orientation: 'LANDSCAPE' | 'PORTRAIT';
  segmentIndex: number;
  yearlyEnergyDcKwh: number;
}

export interface RoofSegmentSummary {
  pitchDegrees: number;
  azimuthDegrees: number;
  panelsCount: number;
  yearlyEnergyDcKwh: number;
  segmentIndex: number;
}

export interface SolarPanelConfig {
  panelsCount: number;
  yearlyEnergyDcKwh: number;
  roofSegmentSummaries: RoofSegmentSummary[];
}

export interface SolarPotential {
  maxArrayPanelsCount: number;
  panelCapacityWatts: number;
  panelHeightMeters: number;
  panelWidthMeters: number;
  panelLifetimeYears: number;
  maxArrayAreaMeters2: number;
  maxSunshineHoursPerYear: number;
  carbonOffsetFactorKgPerMwh: number;
  wholeRoofStats: SizeAndSunshineStats;
  buildingStats: SizeAndSunshineStats;
  roofSegmentStats: RoofSegmentSizeAndSunshineStats[];
  solarPanels: SolarPanel[];
  solarPanelConfigs: SolarPanelConfig[];
  financialAnalyses: object;
}

export interface BuildingInsightsResponse {
  name: string;
  center: LatLng;
  boundingBox: LatLngBox;
  imageryDate: Date;
  imageryProcessedDate: Date;
  postalCode: string;
  administrativeArea: string;
  statisticalArea: string;
  regionCode: string;
  solarPotential: SolarPotential;
  imageryQuality: 'HIGH' | 'MEDIUM' | 'BASE';
}

/**
 * Fetches the building insights information from the Solar API.
 *
 * @param  {LatLng} location Point of interest as latitude longitude.
 * @param  {string} apiKey   Google Cloud API key.
 * @return {Promise<BuildingInsightsResponse>} Building Insights response.
 */
export async function findClosestBuilding(
  location: google.maps.LatLng,
  apiKey: string,
): Promise<BuildingInsightsResponse> {
  const args = {
    'location.latitude': location.lat().toFixed(5),
    'location.longitude': location.lng().toFixed(5),
    // The Solar API always returns the highest quality imagery available.
    requiredQuality: 'BASE',
  };
  const params = new URLSearchParams({ ...args, key: apiKey });

  const response = await fetch(
    `https://solar.googleapis.com/v1/buildingInsights:findClosest?${params}`,
    {
      headers: {
        'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
      },
    }
  );

  const content = await response.json();
  if (response.status !== 200) {
    console.error('findClosestBuilding\n', content);
    throw content;
  }
  return content;
}
```

--------------------------------------------------------------------------------

## Step 3: Parse Roof Geometry and Segments

The JSON response contains detailed geometric properties of the building and its
individual roof segments under the `solarPotential` object.

### Key Roof Geometry Fields

1.  **Building Bounding Box & Center (`center`, `boundingBox`):** Located at the
    root of the response, defining the geographic center and southwest/northeast
    bounds of the building.
2.  **Whole Roof Dimensions (`solarPotential.wholeRoofStats` &
    `solarPotential.buildingStats`):**
    -   `areaMeters2`: Total surface area of the roof in square meters
        (accounting for tilt).
    -   `groundAreaMeters2`: Total ground footprint area in square meters.
    -   `sunshineQuantiles`: Array of annual sunshine hours across the roof.
3.  **Individual Roof Segments (`solarPotential.roofSegmentStats`):** An array
    where each item represents a distinct plane/segment of the roof:
    -   `pitchDegrees`: Tilt angle of the roof segment relative to horizontal.
    -   `azimuthDegrees`: Compass direction the roof segment faces (e.g., `180`
        is due south, `90` is east, `270` is west).
    -   `planeHeightAtCenterMeters`: Height of the roof segment plane at its
        center point in meters.
    -   `center` & `boundingBox`: Specific coordinates and bounds for that
        individual segment.
    -   `stats`: `areaMeters2`, `groundAreaMeters2`, and `sunshineQuantiles`
        specific to that segment.

### Filtering Panels by Roof Segment Geometry

Every panel in `solarPotential.solarPanels` and summary in
`solarPotential.solarPanelConfigs[].roofSegmentSummaries` includes a
`segmentIndex` corresponding to the index in the `roofSegmentStats` array.

To select solar panels on roof segments with specific geometric characteristics
(for example, south-facing roof segments):

1.  Iterate through `solarPotential.roofSegmentStats` and find segments where
    `azimuthDegrees` is between `90` and `270`.
2.  Record the array index (`segmentIndex`) of those matching segments.
3.  Filter `solarPotential.solarPanels` or `roofSegmentSummaries` where
    `segmentIndex` matches your recorded indices.

### Example Response Snippet

```json
{
  "name": "buildings/ChIJh0CMPQW7j4ARLrRiVvmg6Vs",
  "center": {
    "latitude": 37.4449439,
    "longitude": -122.13914659999998
  },
  "imageryDate": {
    "year": 2022,
    "month": 8,
    "day": 14
  },
  "postalCode": "94303",
  "administrativeArea": "CA",
  "statisticalArea": "06085511100",
  "regionCode": "US",
  "solarPotential": {
    "maxArrayPanelsCount": 1163,
    "maxArrayAreaMeters2": 1903.5983,
    "maxSunshineHoursPerYear": 1802,
    "carbonOffsetFactorKgPerMwh": 428.9201,
    "wholeRoofStats": {
      "areaMeters2": 2399.3958,
      "sunshineQuantiles": [351, 1396, 1474, 1527, 1555, 1596, 1621, 1640, 1664, 1759, 1864],
      "groundAreaMeters2": 2279.71
    },
    "buildingStats": {
      "areaMeters2": 2533.1233,
      "sunshineQuantiles": [348, 1376, 1460, 1519, 1550, 1590, 1618, 1638, 1662, 1756, 1864],
      "groundAreaMeters2": 2356.03
    },
    "roofSegmentStats": [
      {
        "pitchDegrees": 11.350553,
        "azimuthDegrees": 269.6291,
        "stats": {
          "areaMeters2": 452.00052,
          "sunshineQuantiles": [408, 1475, 1546, 1575, 1595, 1606, 1616, 1626, 1635, 1643, 1761],
          "groundAreaMeters2": 443.16
        },
        "center": {
          "latitude": 37.444972799999995,
          "longitude": -122.13936369999999
        },
        "boundingBox": {
          "sw": {
            "latitude": 37.444732099999996,
            "longitude": -122.1394224
          },
          "ne": {
            "latitude": 37.4451909,
            "longitude": -122.13929279999999
          }
        },
        "planeHeightAtCenterMeters": 10.7835045
      }
    ],
    "solarPanels": [
      {
        "center": {
          "latitude": 37.4449659,
          "longitude": -122.139089
        },
        "orientation": "LANDSCAPE",
        "yearlyEnergyDcKwh": 455.40714,
        "segmentIndex": 1
      }
    ]
  },
  "imageryQuality": "HIGH",
  "imageryProcessedDate": {
    "year": 2023,
    "month": 8,
    "day": 4
  }
}
```
