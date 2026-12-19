const MAP_LIBRARY_URL = "https://unpkg.com/maplibre-gl@6.7.0/dist/maplibre-gl.mjs";
const MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/bright";
const INDIA_CENTER = [78.9629, 20.5937];
let mapLibrePromise;

function loadMapLibre() {
  mapLibrePromise ||= import(MAP_LIBRARY_URL);
  return mapLibrePromise;
}

function readCoordinatePair(latitude, longitude) {
  if (latitude == null || longitude == null || String(latitude).trim() === "" || String(longitude).trim() === "") {
    return null;
  }
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return null;
  }
  return { latitude: lat, longitude: lng };
}

function coordinateInputs(form) {
  return {
    latitude: form.querySelector('[name="listing[latitude]"]'),
    longitude: form.querySelector('[name="listing[longitude]"]'),
  };
}

function mapMarker(maplibregl, map, initialCoordinates) {
  if (!initialCoordinates) return null;
  return new maplibregl.Marker({ color: "#a95c43" })
    .setLngLat([initialCoordinates.longitude, initialCoordinates.latitude])
    .addTo(map);
}

function listingAddress(form) {
  return ["location", "city", "state", "country"]
    .map((field) => form.querySelector(`[name="listing[${field}]"]`)?.value?.trim())
    .filter(Boolean);
}

async function geocodeAddress(parts) {
  const candidates = [...new Set([
    parts.filter(Boolean).join(", "),
    parts[1],
    parts[0],
  ].filter(Boolean))];

  for (const name of candidates) {
    const query = new URLSearchParams({ name, count: "1", language: "en", format: "json" });
    const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${query}`);
    if (!response.ok) continue;
    const data = await response.json();
    const place = data.results?.[0];
    const coordinates = readCoordinatePair(place?.latitude, place?.longitude);
    if (coordinates) return { ...coordinates, name: place.name || name };
  }
  return null;
}

async function initializePropertyMap(element) {
  const form = element.closest("form");
  const status = form?.querySelector("[data-map-status]");
  if (!form) return;
  const inputs = coordinateInputs(form);
  const initialCoordinates = readCoordinatePair(inputs.latitude?.value, inputs.longitude?.value)
    || readCoordinatePair(element.dataset.latitude, element.dataset.longitude);

  try {
    const maplibregl = await loadMapLibre();
    const map = new maplibregl.Map({
      container: element,
      style: MAP_STYLE_URL,
      center: initialCoordinates
        ? [initialCoordinates.longitude, initialCoordinates.latitude]
        : INDIA_CENTER,
      zoom: initialCoordinates ? 15 : 4.5,
    });
    map.addControl(new maplibregl.NavigationControl(), "top-right");

    let marker = mapMarker(maplibregl, map, initialCoordinates);
    const setPin = (coordinates, moveMap = false) => {
      if (!inputs.latitude || !inputs.longitude) return;
      inputs.latitude.value = coordinates.latitude.toFixed(6);
      inputs.longitude.value = coordinates.longitude.toFixed(6);
      const point = [coordinates.longitude, coordinates.latitude];
      if (marker) marker.setLngLat(point);
      else marker = new maplibregl.Marker({ color: "#a95c43" }).setLngLat(point).addTo(map);
      if (moveMap) map.easeTo({ center: point, zoom: Math.max(map.getZoom(), 14) });
      if (status) status.textContent = `Pin selected at ${coordinates.latitude.toFixed(5)}, ${coordinates.longitude.toFixed(5)}.`;
    };

    map.on("click", (event) => setPin({ latitude: event.lngLat.lat, longitude: event.lngLat.lng }));
    for (const input of [inputs.latitude, inputs.longitude]) {
      input?.addEventListener("change", () => {
        const coordinates = readCoordinatePair(inputs.latitude?.value, inputs.longitude?.value);
        if (coordinates) setPin(coordinates, true);
        else if (status) status.textContent = "Enter both a valid latitude and longitude, or select a point on the map.";
      });
    }

    form.querySelector("[data-map-search]")?.addEventListener("click", async () => {
      const button = form.querySelector("[data-map-search]");
      if (button) button.disabled = true;
      if (status) status.textContent = "Searching this address…";
      try {
        const place = await geocodeAddress(listingAddress(form));
        if (!place) {
          if (status) status.textContent = "No address match found. Move the map and click the property's location.";
          return;
        }
        map.flyTo({ center: [place.longitude, place.latitude], zoom: 14 });
        if (status) status.textContent = `Map centered near ${place.name}. Click the property's exact location to place the pin.`;
      } catch {
        if (status) status.textContent = "Address search is unavailable. Move the map and click the property's location.";
      } finally {
        if (button) button.disabled = false;
      }
    });

    map.on("error", () => {
      if (status) status.textContent = "Map tiles are unavailable. You can still enter valid coordinates below.";
    });
    if (status && initialCoordinates) {
      status.textContent = `Current pin: ${initialCoordinates.latitude.toFixed(5)}, ${initialCoordinates.longitude.toFixed(5)}.`;
    }
  } catch {
    if (status) status.textContent = "Interactive map is unavailable. Enter the property's latitude and longitude below.";
  }
}

async function initializeDetailMap(element) {
  const coordinates = readCoordinatePair(element.dataset.latitude, element.dataset.longitude);
  let center = coordinates;
  if (!center) {
    try {
      center = await geocodeAddress([
        element.dataset.location,
        element.dataset.city,
        element.dataset.state,
        element.dataset.country,
      ]);
    } catch {
      center = null;
    }
  }
  if (!center) {
    element.hidden = true;
    return;
  }

  try {
    const maplibregl = await loadMapLibre();
    const map = new maplibregl.Map({
      container: element,
      style: MAP_STYLE_URL,
      center: [center.longitude, center.latitude],
      zoom: coordinates ? 15 : 11,
    });
    map.addControl(new maplibregl.NavigationControl(), "top-right");
    const marker = new maplibregl.Marker({ color: "#a95c43" })
      .setLngLat([center.longitude, center.latitude]);
    if (coordinates) {
      marker.addTo(map);
    } else {
      const popupContent = document.createElement("div");
      const heading = document.createElement("h6");
      heading.textContent = element.dataset.location || "Property location";
      const countryText = document.createElement("p");
      countryText.textContent = element.dataset.country || "";
      popupContent.append(heading, countryText);
      marker.setPopup(new maplibregl.Popup({ offset: 25 }).setDOMContent(popupContent)).addTo(map);
    }
  } catch {
    element.hidden = true;
  }
}

document.querySelectorAll("[data-property-map]").forEach(initializePropertyMap);
const detailMap = document.getElementById("map");
if (detailMap) initializeDetailMap(detailMap);
