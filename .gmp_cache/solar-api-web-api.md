---
name: solar-api-web-api
description: Use this skill when the user wants to evaluate solar potential, roof geometry, or sunlight exposure for buildings at a specific location using the Google Maps Platform Solar API. This skill should be triggered to estimate solar panel capacity, annual sunshine hours, carbon offset potential, and financial benefits of solar installations via HTTP REST endpoints, or to retrieve GeoTIFF data layers including RGB aerial imagery, Digital Surface Models (DSM), building rooftop masks, annual or monthly solar flux, and hourly shade.
license: Apache-2.0
metadata:
  version: 1.0.54
---

> [!IMPORTANT] **Core Dependency:** This skill requires active context from
> [google-maps-platform/SKILL.md](https://www.gstatic.com/googlemapsplatform-agent-skills/google-maps-platform/SKILL.md).

### Overview

Use this skill to integrate the Google Maps Platform Solar API via HTTP REST
requests. The Solar API provides comprehensive solar potential data and
geospatial imagery for buildings and surrounding areas to accelerate solar
installation design and evaluation.

Through its primary REST endpoints (`buildingInsights` and `dataLayers`), this
skill enables you to:

-   **Analyze Building Solar Potential**: Retrieve roof segment geometry,
    maximum solar panel capacity, panel configurations, annual sunshine hours,
    carbon offset estimates, and financial savings projections for a specified
    coordinate.
-   **Fetch Geospatial Data Layers**: Obtain URLs for GeoTIFF files covering a
    specified region, including RGB aerial imagery, Digital Surface Model (DSM)
    elevation topography, building rooftop masks, annual and monthly sunlight
    flux, and hourly shade data.

## Primary Orchestration Integration Workflow

Follow this multi-phase sequential integration checklist to compose features
robustly. For each phase, read the referenced capability sub-workflow file and
satisfy its *Evidence Checkpoint* before advancing.

### Phase 1: Feature Layer & Custom Enrichment (Supplemental)

#### Feature Module: Environment (Optional - Use-Case Dependent)

-   [ ] **Returns an estimate of the number, dimensions, and layout of solar
    panels that can be installed on the roof of a building at a specified
    location using the Solar API buildingInsights endpoint.** Read
    [references/return-estimate-number-and-size-solar-panels-that-can-be-installed-roof-building-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-estimate-number-and-size-solar-panels-that-can-be-installed-roof-building-specified-location.md).
    *Trigger Condition*: Use when the user wants to estimate solar panel count,
    panel dimensions, or panel configuration layouts for a building roof.
    *Evidence Checkpoint*: HTTP 200 OK response containing a JSON payload with
    `solarPotential.maxArrayPanelsCount`, `panelHeightMeters`,
    `panelWidthMeters`, and `solarPanelConfigs`.
-   [ ] **Returns an estimate of the maximum hours of sunshine per year received
    on the roof of a building at a specified location via the Solar API
    buildingInsights endpoint.** Read
    [references/return-estimate-hours-sunshine-per-year-roof-building-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-estimate-hours-sunshine-per-year-roof-building-specified-location.md).
    *Trigger Condition*: Use when the user needs to determine annual sunshine
    hours or solar exposure duration for a specific building rooftop. *Evidence
    Checkpoint*: HTTP 200 OK response containing a JSON payload with
    `solarPotential.maxSunshineHoursPerYear`.
-   [ ] **Returns an estimate of the carbon offset potential (in kilograms of
    CO2 per MWh) achieved by installing solar panels on a building at a
    specified location.** Read
    [references/return-estimate-carbon-offset-potential-solar-panels-roof-building-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-estimate-carbon-offset-potential-solar-panels-roof-building-specified-location.md).
    *Trigger Condition*: Use when the user asks to calculate carbon offset
    potential, CO2 reduction, or environmental impact of a rooftop solar
    installation. *Evidence Checkpoint*: HTTP 200 OK response containing a JSON
    payload with `solarPotential.carbonOffsetFactorKgPerMwh`.
-   [ ] **Returns detailed geometry and structural data for a building's roof at
    a specified location, including total area, pitch, azimuth, and individual
    roof segment statistics.** Read
    [references/return-details-about-geometry-roof-building-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-details-about-geometry-roof-building-specified-location.md).
    *Trigger Condition*: Use when the user wants to retrieve roof geometry, roof
    segment areas, pitch, azimuth angles, or bounding boxes for a building.
    *Evidence Checkpoint*: HTTP 200 OK response containing a JSON payload with
    `solarPotential.wholeRoofStats` and `solarPotential.roofSegmentStats`.
-   [ ] **Returns financial analyses and potential cost savings for installing
    solar panels on a building roof, covering cash purchase, financing, and
    leasing options.** Read
    [references/return-information-about-potential-financial-benefits-installing-solar-panels-roof-building-specifie.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-information-about-potential-financial-benefits-installing-solar-panels-roof-building-specifie.md).
    *Trigger Condition*: Use when the user wants to calculate financial
    benefits, cost savings, solar incentives, leasing costs, or ROI for a
    rooftop solar installation. *Evidence Checkpoint*: HTTP 200 OK response
    containing a JSON payload with `solarPotential.financialAnalyses`.
-   [ ] **Returns the download URL for a GeoTIFF file containing an RGB aerial
    photograph of a specified location using the Solar API dataLayers
    endpoint.** Read
    [references/return-url-geo-tiff-file-rgb-aerial-image-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-url-geo-tiff-file-rgb-aerial-image-specified-location.md).
    *Trigger Condition*: Use when the user wants to fetch or display an RGB
    aerial image GeoTIFF for a specific geographic coordinate and radius.
    *Evidence Checkpoint*: HTTP 200 OK response from `dataLayers:get` containing
    a valid `rgbUrl` string, and subsequent GeoTIFF download returning binary
    image data with an API key appended.
-   [ ] **Returns the download URL for a GeoTIFF file containing Digital Surface
    Model (DSM) elevation and topography data (in meters above EGM96 sea level)
    for a specified location.** Read
    [references/return-url-geo-tiff-file-containing-digital-surface-model-dsm-elevation-topography-data-natural-and.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-url-geo-tiff-file-containing-digital-surface-model-dsm-elevation-topography-data-natural-and.md).
    *Trigger Condition*: Use when the user needs Digital Surface Model (DSM)
    data, 3D elevation data, or height topography of natural and built features
    at a location. *Evidence Checkpoint*: HTTP 200 OK response from
    `dataLayers:get` containing a valid `dsmUrl` string for downloading the DSM
    GeoTIFF file.
-   [ ] **Returns the download URL for a GeoTIFF file containing a building
    rooftop mask that identifies exact roof footprints versus non-roof areas at
    a specified location.** Read
    [references/return-url-geo-tiff-file-building-rooftop-mask-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-url-geo-tiff-file-building-rooftop-mask-specified-location.md).
    *Trigger Condition*: Use when the user wants to retrieve a building rooftop
    mask GeoTIFF to identify where roofs are located in an aerial view.
    *Evidence Checkpoint*: HTTP 200 OK response from `dataLayers:get` containing
    a valid `maskUrl` string for downloading the rooftop mask GeoTIFF file.
-   [ ] **Returns the download URL for a GeoTIFF file containing annual solar
    flux data (annual sunlight in kWh/kW/year) for roofs at a specified
    location.** Read
    [references/return-url-geo-tiff-file-containing-annual-sunlight-flux-data-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-url-geo-tiff-file-containing-annual-sunlight-flux-data-specified-location.md).
    *Trigger Condition*: Use when the user wants to retrieve an annual sunlight
    or annual solar flux GeoTIFF heatmap for a specified location. *Evidence
    Checkpoint*: HTTP 200 OK response from `dataLayers:get` containing a valid
    `annualFluxUrl` string for downloading the annual flux GeoTIFF file.
-   [ ] **Returns the download URL for a 12-band GeoTIFF file containing monthly
    solar flux (sunlight) data for each month of the year at a specified
    location.** Read
    [references/return-url-geo-tiff-file-containing-monthly-sunlight-flux-data-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-url-geo-tiff-file-containing-monthly-sunlight-flux-data-specified-location.md).
    *Trigger Condition*: Use when the user wants to retrieve monthly sunlight or
    monthly solar flux GeoTIFF data across all 12 months for a location.
    *Evidence Checkpoint*: HTTP 200 OK response from `dataLayers:get` containing
    a valid `monthlyFluxUrl` string for downloading the 12-band monthly flux
    GeoTIFF file.
-   [ ] **Returns 12 download URLs for GeoTIFF files containing hourly shade
    data (24 hours per file, bitmask encoded by day of month) grouped by month
    for a specified location.** Read
    [references/return-url-geo-tiff-file-containing-hourly-shade-data-grouped-month-specified-location.md](https://www.gstatic.com/googlemapsplatform-agent-skills/solar-api-web-api/references/return-url-geo-tiff-file-containing-hourly-shade-data-grouped-month-specified-location.md).
    *Trigger Condition*: Use when the user wants to retrieve hourly shade
    GeoTIFF data or analyze hourly roof shading patterns across different
    months. *Evidence Checkpoint*: HTTP 200 OK response from `dataLayers:get`
    containing the `hourlyShadeUrls` array with 12 valid GeoTIFF URLs.
