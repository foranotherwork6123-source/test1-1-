/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  LatLngPoint,
  TripRecord,
  haversineMeters
} from './routeSimulationEngine';

export interface ResolvedPlace {
  specificName: string | null;
  locality: string | null;
  city: string | null;
  displayLabel: string | null;
  source: 'metadata' | 'cache' | 'nominatim' | 'nearby-known' | 'unknown';
  needsRetry: boolean;
}

export interface RouteNamingResult {
  title: string;
  startLocation: string;
  destination: string;
  actualDistanceM: number;
  namingPendingRetry: boolean;
}

interface CachedGeocodeEntry {
  lat: number;
  lng: number;
  specificName: string | null;
  locality: string | null;
  city: string | null;
  displayLabel: string | null;
  savedAt: number;
}

interface KnownLocalityEntry {
  lat: number;
  lng: number;
  specificName: string;
  locality: string;
  city: string;
  maxRadiusM?: number;
}

const GEOCODE_CACHE_KEY = 'autoSentinel_nominatimGeocodeCache_v1';
const MAX_CACHE_ENTRIES = 300;
const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/reverse';
const NOMINATIM_MIN_INTERVAL_MS = 1150; // Strictly respect Nominatim <= 1 req/sec policy
const NOMINATIM_COOLDOWN_MS = 45000; // Wait 45s after rate-limit/network failure before retrying
const NEARBY_CACHE_RADIUS_M = 350;
const NEARBY_CACHE_OFFLINE_RADIUS_M = 1000;
const DEFAULT_KNOWN_RADIUS_M = 1200;

// In-memory geocode cache synced with localStorage
let cacheLoaded = false;
const memoryGeocodeCache = new Map<string, CachedGeocodeEntry>();
const inFlightLookups = new Map<string, Promise<ResolvedPlace>>();

// Sequential FIFO rate-limiter state for Nominatim
let nominatimQueueTail: Promise<void> = Promise.resolve();
let lastNominatimRequestTs = 0;
let nominatimCooldownUntil = 0;

// Generic placeholder location strings that must trigger reverse geocoding
const PLACEHOLDER_LOCATION_PATTERNS: RegExp[] = [
  /^auto\s*(start|end|recorded)/i,
  /^device\s*gps\s*(start|end)/i,
  /^real\s*gps\s*(road\s*)?(start|end)/i,
  /^bhopal\s*corridor\s*(start|waypoint|end)/i,
  /^unknown\s*location/i,
  /^(origin|start|end|destination|waypoint|point\s*\d*)$/i,
  /^-+$/
];

const GENERIC_TITLE_PATTERNS: RegExp[] = [
  /^auto[- ]?recorded\s+route/i,
  /^live\s+device\s+journey/i,
  /^unknown\s+location/i,
  /^route\s*#?\d+/i,
  /^trip\s*#?\d+/i
];

// Curated real-world localities & landmarks used ONLY when Nominatim is offline/rate-limited
// and the GPS point falls reliably within proximity (never invents names for distant points).
const KNOWN_LOCALITIES: KnownLocalityEntry[] = [
  // Bhopal localities & landmarks
  { lat: 23.2599, lng: 77.4126, specificName: 'Peer Gate', locality: 'Peer Gate', city: 'Bhopal' },
  { lat: 23.2572, lng: 77.4092, specificName: 'Moti Masjid', locality: 'Old Bhopal', city: 'Bhopal' },
  { lat: 23.2512, lng: 77.4038, specificName: 'Kamla Park', locality: 'VIP Road', city: 'Bhopal' },
  { lat: 23.2412, lng: 77.4032, specificName: 'Polytechnic Square', locality: 'Shyamla Hills', city: 'Bhopal' },
  { lat: 23.2348, lng: 77.4112, specificName: 'New Market', locality: 'New Market', city: 'Bhopal' },
  { lat: 23.2338, lng: 77.4188, specificName: 'Link Road No. 1', locality: 'TT Nagar', city: 'Bhopal' },
  { lat: 23.2335, lng: 77.4302, specificName: 'DB City Mall', locality: 'MP Nagar', city: 'Bhopal' },
  { lat: 23.2315, lng: 77.4342, specificName: 'MP Nagar Zone 2', locality: 'MP Nagar', city: 'Bhopal' },
  { lat: 23.2448, lng: 77.4258, specificName: 'Vallabh Bhawan', locality: 'Arera Hills', city: 'Bhopal' },
  { lat: 23.2564, lng: 77.4184, specificName: 'Jehangirabad', locality: 'Jehangirabad', city: 'Bhopal' },
  { lat: 23.2167, lng: 77.4344, specificName: 'Arera Colony', locality: 'Arera Colony', city: 'Bhopal' },
  { lat: 23.1994, lng: 77.4216, specificName: 'Shahpura', locality: 'Shahpura', city: 'Bhopal' },
  { lat: 23.2465, lng: 77.4660, specificName: 'BHEL Township', locality: 'BHEL', city: 'Bhopal' },
  { lat: 23.2292, lng: 77.4396, specificName: 'Rani Kamlapati Station', locality: 'Habibganj', city: 'Bhopal' },
  { lat: 23.1765, lng: 77.4169, specificName: 'Kolar Road', locality: 'Kolar Road', city: 'Bhopal' },

  // Delhi / NCR localities & landmarks
  { lat: 28.5494, lng: 77.2067, specificName: 'Hauz Khas Enclave', locality: 'Hauz Khas Enclave', city: 'Delhi' },
  { lat: 28.5673, lng: 77.2091, specificName: 'AIIMS', locality: 'Ansari Nagar', city: 'Delhi' },
  { lat: 28.5893, lng: 77.2110, specificName: 'Safdarjung Tomb', locality: 'Jor Bagh', city: 'Delhi' },
  { lat: 28.6108, lng: 77.2265, specificName: 'India Gate', locality: 'India Gate', city: 'Delhi' },
  { lat: 28.6319, lng: 77.2167, specificName: 'Connaught Place', locality: 'Connaught Place', city: 'Delhi' },
  { lat: 28.5484, lng: 77.2412, specificName: 'Greater Kailash', locality: 'Greater Kailash', city: 'Delhi' },
  { lat: 28.5458, lng: 77.1995, specificName: 'IIT Delhi Gate', locality: 'Hauz Khas', city: 'Delhi' },
  { lat: 28.5564, lng: 77.1636, specificName: 'Vasant Vihar', locality: 'Vasant Vihar', city: 'Delhi' },
  { lat: 28.5608, lng: 77.1588, specificName: 'Vasant Vihar Sector 2', locality: 'Vasant Vihar Sector 2', city: 'Delhi' },
  { lat: 28.5586, lng: 77.1589, specificName: 'Vasant Vihar Market', locality: 'Vasant Vihar Market', city: 'Delhi' },
  { lat: 28.5425, lng: 77.1216, specificName: 'Mahipalpur', locality: 'Mahipalpur', city: 'Delhi' },
  { lat: 28.4949, lng: 77.0895, specificName: 'DLF Cyber City', locality: 'Cyber City', city: 'Gurugram' },
  { lat: 28.5508, lng: 77.3198, specificName: 'Noida Toll Plaza', locality: 'Sector 14A', city: 'Noida' },
  { lat: 28.4652, lng: 77.5112, specificName: 'Pari Chowk', locality: 'Pari Chowk', city: 'Greater Noida' },

  // Major MP cities for inter-city recognition
  { lat: 23.1815, lng: 79.9864, specificName: 'Civil Lines', locality: 'Civil Lines', city: 'Jabalpur', maxRadiusM: 4500 },
  { lat: 22.7196, lng: 75.8577, specificName: 'Rajwada', locality: 'Rajwada', city: 'Indore', maxRadiusM: 4500 }
];

// ---------- Helpers ----------

function normalizeText(value?: string | null): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function areSamePlace(a?: string | null, b?: string | null): boolean {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return false;
  return na === nb;
}

function isPlaceholderLocation(label?: string | null): boolean {
  const trimmed = (label || '').trim();
  if (!trimmed) return true;
  return PLACEHOLDER_LOCATION_PATTERNS.some((re) => re.test(trimmed));
}

export function isGenericTripTitle(title?: string | null): boolean {
  const trimmed = (title || '').trim();
  if (!trimmed) return true;
  return GENERIC_TITLE_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Computes actual trip distance in meters strictly from recorded GPS points.
 */
export function computeTripDistanceMeters(gpsPoints?: LatLngPoint[] | null): number {
  if (!gpsPoints || gpsPoints.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < gpsPoints.length; i++) {
    const prev = gpsPoints[i - 1];
    const curr = gpsPoints[i];
    if (
      typeof prev?.lat === 'number' &&
      typeof prev?.lng === 'number' &&
      typeof curr?.lat === 'number' &&
      typeof curr?.lng === 'number'
    ) {
      total += haversineMeters(prev, curr);
    }
  }
  return total;
}

function makeCoordCacheKey(pt: LatLngPoint): string {
  // 4 decimals (~11m grid) for precise exact lookup; nearby scan covers <= 350m
  return `${pt.lat.toFixed(4)},${pt.lng.toFixed(4)}`;
}

// ---------- Persistent Geocode Cache ----------

function ensureCacheLoaded(): void {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    const raw = localStorage.getItem(GEOCODE_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [key, entry] of Object.entries(parsed)) {
        const e = entry as CachedGeocodeEntry;
        if (e && typeof e.lat === 'number' && typeof e.lng === 'number') {
          memoryGeocodeCache.set(key, e);
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

function persistCache(): void {
  try {
    if (memoryGeocodeCache.size > MAX_CACHE_ENTRIES) {
      const sorted = Array.from(memoryGeocodeCache.entries()).sort(
        (a, b) => a[1].savedAt - b[1].savedAt
      );
      const excess = memoryGeocodeCache.size - MAX_CACHE_ENTRIES;
      for (let i = 0; i < excess; i++) {
        memoryGeocodeCache.delete(sorted[i][0]);
      }
    }
    const obj: Record<string, CachedGeocodeEntry> = {};
    for (const [k, v] of memoryGeocodeCache.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(GEOCODE_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
}

function writeGeocodeCache(pt: LatLngPoint, place: ResolvedPlace): void {
  if (!place.specificName && !place.locality && !place.city) return;
  ensureCacheLoaded();
  const key = makeCoordCacheKey(pt);
  memoryGeocodeCache.set(key, {
    lat: pt.lat,
    lng: pt.lng,
    specificName: place.specificName,
    locality: place.locality,
    city: place.city,
    displayLabel: place.displayLabel,
    savedAt: Date.now()
  });
  persistCache();
}

function findInGeocodeCache(pt: LatLngPoint, maxRadiusM: number): ResolvedPlace | null {
  ensureCacheLoaded();
  const exact = memoryGeocodeCache.get(makeCoordCacheKey(pt));
  if (exact) {
    return {
      specificName: exact.specificName,
      locality: exact.locality,
      city: exact.city,
      displayLabel: exact.displayLabel,
      source: 'cache',
      needsRetry: false
    };
  }

  let closest: CachedGeocodeEntry | null = null;
  let closestDist = maxRadiusM;
  for (const entry of memoryGeocodeCache.values()) {
    const d = haversineMeters(pt, entry);
    if (d <= closestDist) {
      closestDist = d;
      closest = entry;
    }
  }

  if (closest) {
    return {
      specificName: closest.specificName,
      locality: closest.locality,
      city: closest.city,
      displayLabel: closest.displayLabel,
      source: 'cache',
      needsRetry: false
    };
  }
  return null;
}

// ---------- Tier 1: Authentic Metadata Parsing ----------

function inferCityFromKnownProximity(pt?: LatLngPoint | null): string | null {
  if (!pt) return null;
  let bestCity: string | null = null;
  let bestDist = 18000; // 18km metro radius for associating known city context
  for (const k of KNOWN_LOCALITIES) {
    const d = haversineMeters(pt, k);
    if (d < bestDist) {
      bestDist = d;
      bestCity = k.city;
    }
  }
  return bestCity;
}

function parseMetadataPlace(
  label?: string | null,
  coord?: LatLngPoint | null
): ResolvedPlace | null {
  if (isPlaceholderLocation(label)) return null;
  const clean = (label || '').trim();

  // Pattern: "Locality, City" (e.g. "Hauz Khas Enclave, Delhi", "Cyber City, Gurugram")
  const commaParts = clean
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (commaParts.length >= 2) {
    const locality = commaParts[0];
    const city = commaParts[commaParts.length - 1];
    return {
      specificName: locality,
      locality,
      city,
      displayLabel: `${locality}, ${city}`,
      source: 'metadata',
      needsRetry: false
    };
  }

  // Pattern: Single string containing an explicit city prefix (e.g. "Greater Noida Pari Chowk", "Noida Toll Plaza")
  const explicitCityMatches: { regex: RegExp; city: string }[] = [
    { regex: /\bgreater\s+noida\b/i, city: 'Greater Noida' },
    { regex: /\bnoida\b/i, city: 'Noida' },
    { regex: /\bgurugram\b|\bgurgaon\b/i, city: 'Gurugram' },
    { regex: /\bnew\s+delhi\b|\bdelhi\b/i, city: 'Delhi' },
    { regex: /\bbhopal\b/i, city: 'Bhopal' },
    { regex: /\bindore\b/i, city: 'Indore' },
    { regex: /\bjabalpur\b/i, city: 'Jabalpur' }
  ];

  for (const m of explicitCityMatches) {
    if (m.regex.test(clean)) {
      const strippedLocality = clean.replace(m.regex, '').replace(/^[-,\s]+|[-,\s]+$/g, '').trim();
      const locality = strippedLocality || clean;
      return {
        specificName: clean,
        locality,
        city: m.city,
        displayLabel: clean,
        source: 'metadata',
        needsRetry: false
      };
    }
  }

  // Authentic local area without city suffix (e.g. "Vasant Vihar Sector 2")
  const inferredCity = inferCityFromKnownProximity(coord);
  return {
    specificName: clean,
    locality: clean,
    city: inferredCity,
    displayLabel: clean,
    source: 'metadata',
    needsRetry: false
  };
}

// ---------- Tier 4: Nearest Reliably Identified Locality / Landmark ----------

function findNearestKnownLocality(
  pt: LatLngPoint,
  markNeedsRetry: boolean
): ResolvedPlace | null {
  let best: KnownLocalityEntry | null = null;
  let bestDist = Infinity;

  for (const entry of KNOWN_LOCALITIES) {
    const maxR = entry.maxRadiusM ?? DEFAULT_KNOWN_RADIUS_M;
    const d = haversineMeters(pt, entry);
    if (d <= maxR && d < bestDist) {
      bestDist = d;
      best = entry;
    }
  }

  if (!best) return null;
  const displayLabel =
    best.locality && best.city && !areSamePlace(best.locality, best.city)
      ? `${best.locality}, ${best.city}`
      : best.locality || best.city;

  return {
    specificName: best.specificName,
    locality: best.locality,
    city: best.city,
    displayLabel,
    source: 'nearby-known',
    needsRetry: markNeedsRetry
  };
}

// ---------- Tier 3: Rate-Limited OpenStreetMap Nominatim Client ----------

function buildDisplayLabel(
  specificName: string | null,
  locality: string | null,
  city: string | null
): string | null {
  const primary = locality || specificName;
  if (primary && city && !areSamePlace(primary, city)) {
    return `${primary}, ${city}`;
  }
  return primary || city || null;
}

function parseNominatimResponse(data: any): ResolvedPlace | null {
  if (!data || data.error) return null;
  const addr = data.address || {};

  const rawName = typeof data.name === 'string' ? data.name.trim() : '';
  const isHouseNumberOnly = /^\d+[A-Za-z/-]*$/.test(rawName);

  const landmark =
    (!isHouseNumberOnly && rawName) ||
    addr.amenity ||
    addr.tourism ||
    addr.leisure ||
    addr.building ||
    addr.historic ||
    addr.railway ||
    addr.shop ||
    null;

  const locality =
    addr.neighbourhood ||
    addr.suburb ||
    addr.quarter ||
    addr.residential ||
    addr.city_district ||
    addr.village ||
    addr.hamlet ||
    addr.borough ||
    addr.road ||
    null;

  const city =
    addr.city ||
    addr.town ||
    addr.municipality ||
    addr.state_district ||
    addr.county ||
    null;

  const specificName =
    (typeof landmark === 'string' && landmark.trim()) ||
    (typeof addr.road === 'string' && addr.road.trim()) ||
    (typeof locality === 'string' && locality.trim()) ||
    null;

  const cleanLocality =
    (typeof locality === 'string' && locality.trim()) ||
    specificName ||
    null;

  const cleanCity =
    (typeof city === 'string' && city.trim()) ||
    null;

  if (!specificName && !cleanLocality && !cleanCity) return null;

  return {
    specificName,
    locality: cleanLocality,
    city: cleanCity,
    displayLabel: buildDisplayLabel(specificName, cleanLocality, cleanCity),
    source: 'nominatim',
    needsRetry: false
  };
}

function enqueueNominatimFetch(pt: LatLngPoint): Promise<ResolvedPlace | null> {
  if (Date.now() < nominatimCooldownUntil) {
    return Promise.resolve(null);
  }

  let resolveResult!: (value: ResolvedPlace | null) => void;
  const resultPromise = new Promise<ResolvedPlace | null>((resolve) => {
    resolveResult = resolve;
  });

  nominatimQueueTail = nominatimQueueTail.then(async () => {
    if (Date.now() < nominatimCooldownUntil) {
      resolveResult(null);
      return;
    }

    const elapsed = Date.now() - lastNominatimRequestTs;
    if (elapsed < NOMINATIM_MIN_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, NOMINATIM_MIN_INTERVAL_MS - elapsed));
    }

    lastNominatimRequestTs = Date.now();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);

    try {
      const url = `${NOMINATIM_ENDPOINT}?format=jsonv2&lat=${pt.lat.toFixed(6)}&lon=${pt.lng.toFixed(6)}&zoom=18&addressdetails=1&accept-language=en`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json'
        }
      });

      if (res.status === 429 || res.status >= 500) {
        nominatimCooldownUntil = Date.now() + NOMINATIM_COOLDOWN_MS;
        resolveResult(null);
        return;
      }

      if (!res.ok) {
        resolveResult(null);
        return;
      }

      const json = await res.json();
      const parsed = parseNominatimResponse(json);
      if (parsed) {
        writeGeocodeCache(pt, parsed);
      }
      resolveResult(parsed);
    } catch {
      // Network offline or CORS/timeout error — pause retries briefly rather than spamming
      nominatimCooldownUntil = Date.now() + NOMINATIM_COOLDOWN_MS;
      resolveResult(null);
    } finally {
      clearTimeout(timer);
    }
  });

  return resultPromise;
}

/**
 * Full 5-tier endpoint resolver:
 * 1. Authentic metadata -> 2. Cache -> 3. Nominatim -> 4. Nearby cache/known locality -> 5. Unknown Location
 */
export async function resolveEndpointLocation(
  pt: LatLngPoint | null | undefined,
  existingMetadata?: string | null
): Promise<ResolvedPlace> {
  // Tier 1: Authentic existing metadata first
  const metaPlace = parseMetadataPlace(existingMetadata, pt);
  if (metaPlace) return metaPlace;

  if (!pt || typeof pt.lat !== 'number' || typeof pt.lng !== 'number') {
    return {
      specificName: null,
      locality: null,
      city: null,
      displayLabel: null,
      source: 'unknown',
      needsRetry: false
    };
  }

  // Tier 2: Persistent exact / nearby cache (<= 350m)
  const cached = findInGeocodeCache(pt, NEARBY_CACHE_RADIUS_M);
  if (cached) return cached;

  // Deduplicate concurrent requests for the same grid cell
  const cellKey = makeCoordCacheKey(pt);
  const existingFlight = inFlightLookups.get(cellKey);
  if (existingFlight) return existingFlight;

  const lookupPromise = (async (): Promise<ResolvedPlace> => {
    try {
      // Tier 3: OpenStreetMap Nominatim reverse geocoding (rate-limited queue)
      const nominatimPlace = await enqueueNominatimFetch(pt);
      if (nominatimPlace) return nominatimPlace;

      // Tier 4a: Wider cached geocoding results (<= 1 km) if Nominatim unavailable
      const widerCache = findInGeocodeCache(pt, NEARBY_CACHE_OFFLINE_RADIUS_M);
      if (widerCache) {
        return { ...widerCache, needsRetry: true };
      }

      // Tier 4b: Nearest reliably matched locality / landmark (<= 1.2 km)
      const knownNearby = findNearestKnownLocality(pt, true);
      if (knownNearby) return knownNearby;

      // Tier 5: Final fallback — never invent names
      return {
        specificName: null,
        locality: null,
        city: null,
        displayLabel: null,
        source: 'unknown',
        needsRetry: true
      };
    } finally {
      inFlightLookups.delete(cellKey);
    }
  })();

  inFlightLookups.set(cellKey, lookupPromise);
  return lookupPromise;
}

/**
 * Synchronous fast resolver (Tier 1 metadata -> Tier 2 cache -> Tier 4 nearby known -> Tier 5 unknown).
 * Used for instant initial display before async Nominatim enrichment completes.
 */
export function resolveEndpointLocationSync(
  pt: LatLngPoint | null | undefined,
  existingMetadata?: string | null
): ResolvedPlace {
  const metaPlace = parseMetadataPlace(existingMetadata, pt);
  if (metaPlace) return metaPlace;

  if (!pt || typeof pt.lat !== 'number' || typeof pt.lng !== 'number') {
    return {
      specificName: null,
      locality: null,
      city: null,
      displayLabel: null,
      source: 'unknown',
      needsRetry: false
    };
  }

  const cached = findInGeocodeCache(pt, NEARBY_CACHE_RADIUS_M);
  if (cached) return cached;

  const knownNearby = findNearestKnownLocality(pt, true);
  if (knownNearby) return knownNearby;

  return {
    specificName: null,
    locality: null,
    city: null,
    displayLabel: null,
    source: 'unknown',
    needsRetry: true
  };
}

// ---------- Intelligent Distance-Aware & City-Aware Title Formatter ----------

export function formatLocationRouteTitle(
  startPlace: ResolvedPlace,
  endPlace: ResolvedPlace,
  actualDistanceM: number
): { title: string; startLocation: string; destination: string } {
  const startLabel =
    startPlace.displayLabel ||
    startPlace.locality ||
    startPlace.specificName ||
    startPlace.city ||
    'Unknown Location';
  const endLabel =
    endPlace.displayLabel ||
    endPlace.locality ||
    endPlace.specificName ||
    endPlace.city ||
    'Unknown Location';

  const startSpecific = startPlace.specificName || startPlace.locality || startPlace.city;
  const endSpecific = endPlace.specificName || endPlace.locality || endPlace.city;
  const startLocality = startPlace.locality || startPlace.specificName || startPlace.city;
  const endLocality = endPlace.locality || endPlace.specificName || endPlace.city;
  const startCity = startPlace.city;
  const endCity = endPlace.city;

  // Rule 1: Very short trips (< 500 meters) -> "Locality Name – Short Trip"
  if (actualDistanceM > 0 && actualDistanceM < 500) {
    const primaryLocality = startLocality || endLocality || startSpecific || endSpecific;
    const title = primaryLocality
      ? `${primaryLocality} – Short Trip`
      : 'Unknown Location – Short Trip';
    return {
      title,
      startLocation: startLabel,
      destination: endLabel === 'Unknown Location' && startLabel !== 'Unknown Location' ? startLabel : endLabel
    };
  }

  // Rule 2: Short trips (500 meters to 1 kilometer)
  if (actualDistanceM >= 500 && actualDistanceM <= 1000) {
    if (!startSpecific && !endSpecific) {
      return {
        title: 'Unknown Location → Destination',
        startLocation: 'Unknown Location',
        destination: 'Destination'
      };
    }
    if (!startSpecific) {
      return {
        title: `Unknown Location → ${endSpecific}`,
        startLocation: 'Unknown Location',
        destination: endLabel
      };
    }
    if (!endSpecific) {
      return {
        title: `${startSpecific} → Unknown Location`,
        startLocation: startLabel,
        destination: 'Unknown Location'
      };
    }

    // If both endpoints are effectively the same locality & same specific place
    if (
      areSamePlace(startSpecific, endSpecific) ||
      (startLocality && endLocality && areSamePlace(startLocality, endLocality) && !startPlace.specificName && !endPlace.specificName)
    ) {
      const area = startLocality || startSpecific;
      return {
        title: `${area} (Short Trip)`,
        startLocation: startLabel,
        destination: endLabel
      };
    }

    return {
      title: `${startSpecific} → ${endSpecific}`,
      startLocation: startLabel,
      destination: endLabel
    };
  }

  // Rule 3: Standard trips (> 1 kilometer) or zero-point edge cases
  if (!startLocality && !endLocality) {
    return {
      title: 'Unknown Location → Destination',
      startLocation: 'Unknown Location',
      destination: 'Destination'
    };
  }
  if (!startLocality) {
    return {
      title: `Unknown Location → ${endCity || endLocality}`,
      startLocation: 'Unknown Location',
      destination: endLabel
    };
  }
  if (!endLocality) {
    return {
      title: `${startCity || startLocality} → Unknown Location`,
      startLocation: startLabel,
      destination: 'Unknown Location'
    };
  }

  // Different cities -> "Starting City → Destination City" (e.g., Jabalpur → Bhopal, Delhi → Gurugram)
  if (startCity && endCity && !areSamePlace(startCity, endCity)) {
    return {
      title: `${startCity} → ${endCity}`,
      startLocation: startLabel,
      destination: endLabel
    };
  }

  // Same city (or shared local area) -> use specific localities/areas
  if (!areSamePlace(startLocality, endLocality)) {
    return {
      title: `${startLocality} → ${endLocality}`,
      startLocation: startLabel,
      destination: endLabel
    };
  }

  // Same locality: check if distinct reliable landmarks/streets differentiate them without misleading
  if (
    startPlace.specificName &&
    endPlace.specificName &&
    !areSamePlace(startPlace.specificName, endPlace.specificName)
  ) {
    return {
      title: `${startPlace.specificName} → ${endPlace.specificName}`,
      startLocation: startLabel,
      destination: endLabel
    };
  }

  // Same locality loop / trip -> "Locality Name (Short Trip)"
  return {
    title: `${startLocality} (Short Trip)`,
    startLocation: startLabel,
    destination: endLabel
  };
}

// ---------- Trip-Level Naming Entry Points ----------

/**
 * Synchronous instant trip naming (uses Tier 1 metadata, Tier 2 cache, or Tier 4 nearby known).
 * Preserves all GPS points, ID, timestamps, distance, and speed stats.
 */
export function resolveTripLocationNamingSync(trip: TripRecord): RouteNamingResult {
  const pts = trip.gpsPoints || [];
  const startPt = pts.length > 0 ? pts[0] : null;
  const endPt = pts.length > 0 ? pts[pts.length - 1] : null;
  const actualDistanceM = computeTripDistanceMeters(pts);

  const startPlace = resolveEndpointLocationSync(startPt, trip.startLocation);
  const endPlace = resolveEndpointLocationSync(endPt, trip.destination);
  const formatted = formatLocationRouteTitle(startPlace, endPlace, actualDistanceM);

  return {
    title: formatted.title,
    startLocation: formatted.startLocation,
    destination: formatted.destination,
    actualDistanceM,
    namingPendingRetry: startPlace.needsRetry || endPlace.needsRetry
  };
}

/**
 * Asynchronous full 5-tier trip naming (including rate-limited OpenStreetMap Nominatim).
 * Preserves all existing GPS coordinates, ID, timestamps, and playback data.
 */
export async function resolveTripLocationNaming(trip: TripRecord): Promise<RouteNamingResult> {
  const pts = trip.gpsPoints || [];
  const startPt = pts.length > 0 ? pts[0] : null;
  const endPt = pts.length > 0 ? pts[pts.length - 1] : null;
  const actualDistanceM = computeTripDistanceMeters(pts);

  // If this trip previously fell back while Nominatim was offline/rate-limited,
  // retry directly from coordinates rather than treating the fallback label as fixed metadata.
  const startMeta = trip.namingPendingRetry ? undefined : trip.startLocation;
  const endMeta = trip.namingPendingRetry ? undefined : trip.destination;

  const startPlace = await resolveEndpointLocation(startPt, startMeta);
  const endPlace = await resolveEndpointLocation(endPt, endMeta);
  const formatted = formatLocationRouteTitle(startPlace, endPlace, actualDistanceM);

  return {
    title: formatted.title,
    startLocation: formatted.startLocation,
    destination: formatted.destination,
    actualDistanceM,
    namingPendingRetry: startPlace.needsRetry || endPlace.needsRetry
  };
}

export function isNominatimInCooldown(): boolean {
  return Date.now() < nominatimCooldownUntil;
}
