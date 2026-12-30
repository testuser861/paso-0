# Digital Surface Model (DSM) Elevation Data

Retrieve the URL of a GeoTIFF file containing Digital Surface Model (DSM)
elevation topography data for natural and built features at a specified location
using the Solar API `dataLayers:get` endpoint.

## Overview

The `dataLayers:get` endpoint provides a URL (`dsmUrl`) pointing to a GeoTIFF
file that represents the topography of the Earth's surface, including natural
terrain, vegetation, and built features like rooftops.

### DSM Layer Specifications

Property                    | Specification
:-------------------------- | :------------
**Response Field**          | `dsmUrl`
**Pixel Depth**             | 32-bit float
**Resolution**              | 0.1 meters/pixel
**Units**                   | Meters above sea level
**No-Data / Invalid Value** | `-9999` (used for invalid locations or areas without data coverage)
**URL Expiration**          | Valid for up to **1 hour** after generation from the `dataLayers:get` request
**Storage Policy**          | Downloaded GeoTIFF files can be stored for up to **30 days**

> **Important:** Because the DSM GeoTIFF contains encoded 32-bit floating-point
> elevation values rather than standard RGB color bands, it will not display
> correctly in standard image viewers and cannot be used directly as an image
> overlay in the Maps JavaScript API without first parsing and rendering the
> raster data.

--------------------------------------------------------------------------------

## Workflow

### Step 1: Request Data Layers

Send an HTTP `GET` request to `https://solar.googleapis.com/v1/dataLayers:get`.
To minimize payload size when you only need the DSM layer, set the `view`
parameter to `DSM_LAYER` (or `IMAGERY_LAYERS` if you also need the RGB and
building mask layers).

#### Request Parameters

*   **`location.latitude`** (Required): Latitude of the center point in decimal
    degrees.
*   **`location.longitude`** (Required): Longitude of the center point in
    decimal degrees.
*   **`radiusMeters`** (Required): The radius (in meters) around the center
    point defining the region to query (e.g., `50` or `100`).
*   **`view`** (Optional): Set to `DSM_LAYER` to specifically return the DSM
    URL, or `FULL_LAYERS` to retrieve all available solar data layers.
*   **`requiredQuality`** (Optional): The minimum quality level allowed in the
    results (`HIGH`, `MEDIUM`, or `LOW`).
*   **`exactQualityRequired`** (Optional): Boolean indicating whether to
    restrict results strictly to the specified quality level.
*   **`pixelSizeMeters`** (Optional): The minimum scale, in meters per pixel, of
    the data to return (defaults to `0.1` for DSM).

#### Example cURL Request

```bash
curl -X GET "https://solar.googleapis.com/v1/dataLayers:get?location.latitude=37.4450&location.longitude=-122.1390&radiusMeters=100&view=DSM_LAYER&key=YOUR_API_KEY" \
  -H "X-Goog-Maps-Solution-ID: gmp_git_agentskills_v1"
```

#### Example JSON Response

```json
{
  "imageryDate": {
    "year": 2022,
    "month": 4,
    "day": 6
  },
  "imageryProcessedDate": {
    "year": 2022,
    "month": 10,
    "day": 15
  },
  "dsmUrl": "https://solar.googleapis.com/v1/geoTiff:get?id=...",
  "imageryQuality": "HIGH"
}
```

--------------------------------------------------------------------------------

### Step 2: Download the DSM GeoTIFF File

The `dsmUrl` returned in the response is a temporary link valid for up to 1
hour. To download the actual GeoTIFF binary file, append your API key
(`&key=YOUR_API_KEY`) to the `dsmUrl` and perform an HTTP `GET` request.

#### Example cURL Download

```bash
curl -X GET "https://solar.googleapis.com/v1/geoTiff:get?id=YOUR_GEOTIFF_ID&key=YOUR_API_KEY" \
  -H "X-Goog-Maps-Solution-ID: gmp_git_agentskills_v1" \
  --output dsm.tif
```

--------------------------------------------------------------------------------

## Code Example (Node.js / TypeScript)

The following example demonstrates how to request the `dsmUrl` from the
`dataLayers:get` endpoint and immediately download the resulting GeoTIFF file.

```javascript
import fs from 'node:fs/promises';

const API_KEY = process.env.GOOGLE_MAPS_API_KEY;

async function fetchDsmGeoTiff(latitude, longitude, radiusMeters = 50, outputPath = 'dsm.tif') {
  // 1. Construct the dataLayers:get URL
  const params = new URLSearchParams({
    'location.latitude': latitude.toString(),
    'location.longitude': longitude.toString(),
    radiusMeters: radiusMeters.toString(),
    view: 'DSM_LAYER',
    key: API_KEY,
  });

  const dataLayersUrl = `https://solar.googleapis.com/v1/dataLayers:get?${params.toString()}`;

  const headers = {
    'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
  };

  // 2. Request the DSM layer metadata and URL
  const response = await fetch(dataLayersUrl, { headers });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Solar API dataLayers request failed (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  if (!data.dsmUrl) {
    throw new Error('dsmUrl was not returned in the response.');
  }

  console.log(`Found DSM GeoTIFF URL (Quality: ${data.imageryQuality})`);

  // 3. Append the API key to the dsmUrl and download the GeoTIFF binary within 1 hour
  const downloadUrl = `${data.dsmUrl}&key=${API_KEY}`;
  const tiffResponse = await fetch(downloadUrl, { headers });

  if (!tiffResponse.ok) {
    throw new Error(`Failed to download DSM GeoTIFF (${tiffResponse.status})`);
  }

  const arrayBuffer = await tiffResponse.arrayBuffer();
  await fs.writeFile(outputPath, Buffer.from(arrayBuffer));
  console.log(`Saved DSM GeoTIFF to ${outputPath}`);
}

// Example usage
fetchDsmGeoTiff(37.4450, -122.1390, 100, 'dsm_elevation.tif').catch(console.error);
```

--------------------------------------------------------------------------------

## Working with DSM Data

1.  **GIS Compatibility**: Load the downloaded `.tif` file directly into GIS
    software (such as QGIS or ArcGIS) or programmatic raster libraries
    (`geotiff.js` in JavaScript, `rasterio` / `GDAL` in Python) to inspect
    elevation values and coordinate reference systems.
2.  **Filtering Invalid Pixels**: Before calculating min/max elevation or
    normalizing the surface model for 3D rendering or visualization, always
    filter out pixels with a value of `-9999`.
3.  **EEA Restrictions**: If your Google Cloud billing address is in the
    European Economic Area (EEA), certain content from the Solar API may not be
    returned in accordance with the Google Maps Platform EEA Terms of Service.
