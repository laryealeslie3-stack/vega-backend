import { env } from '../config/env';

export interface FoundAddress {
  /** What goes in the address field, e.g. "350 5th Avenue" */
  line: string;
  /** City, state and postal code in one text */
  area: string;
  city: string | null;
  state: string | null;
  pincode: string | null;
  latitude: number;
  longitude: number;
}

interface Feature {
  geometry: { coordinates: [number, number] };
  properties: {
    type?: string; osm_value?: string; name?: string; housenumber?: string; street?: string;
    city?: string; district?: string; county?: string; state?: string; postcode?: string;
  };
}

interface Position {
  latitude: number;
  longitude: number;
}

const KEEP_MS = 10 * 60_000;
const KEEP_MAX = 500;
const kept = new Map<string, { until: number; found: FoundAddress[] }>();

/** Villages and neighbourhoods are addresses too: many places have no street names */
const isPlace = (p: Feature['properties']) =>
  p.type === 'district' || p.type === 'locality' || (p.type === 'city' && ['village', 'hamlet', 'town'].includes(p.osm_value ?? ''));

/** Turns the answer of Photon into addresses a cleaner can go to: no big cities or states, no other house number than the typed one */
function toAddresses(features: Feature[], query: string): FoundAddress[] {
  const typedNumber = /^\d+[a-z]?(?=\s)/i.exec(query)?.[0];
  const found = new Map<string, FoundAddress>();
  for (const { properties: p, geometry } of features) {
    const street = p.street ?? (p.type === 'street' ? p.name : undefined);
    if (typedNumber && /^\d/.test(p.housenumber ?? '') && p.housenumber!.toLowerCase() !== typedNumber.toLowerCase()) continue;
    // The map knows the street but not every house on it: keep the number the customer typed
    const number = p.housenumber ?? (p.type === 'street' || isPlace(p) ? typedNumber : undefined);
    const line = isPlace(p)
      ? [number, p.name].filter(Boolean).join(' ')
      : p.housenumber || !p.name || p.type !== 'house'
        ? street && [number, street].filter(Boolean).join(' ')
        : [p.name, street].filter(Boolean).join(', '); // a building without a number is found by its name
    if (!line) continue;
    const city = [p.city, p.district, p.county?.replace(/ tahsil$/i, '')].find((c) => c && c !== p.name) ?? null;
    const area = [city, [p.state, p.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const key = `${line}|${area}`.toLowerCase();
    if (found.has(key)) continue;
    const [longitude, latitude] = geometry.coordinates;
    found.set(key, { line, area, city, state: p.state ?? null, pincode: p.postcode ?? null, latitude, longitude });
  }
  return [...found.values()].slice(0, 5);
}

/**
 * Suggestions while an address is typed, from Photon (https://photon.komoot.io, OpenStreetMap data; no key).
 * Nearby places come first. Returns null when the service does not answer; the address can then still be typed by hand.
 */
export async function searchAddresses(query: string, near?: Position): Promise<FoundAddress[] | null> {
  if (!near) return ask(query);
  // The same names exist all over the world: look around the customer, then in the wider region, never further
  const close = await ask(query, near, 1);
  return close?.length === 0 ? ask(query, near, 5) : close;
}

async function load(params: URLSearchParams): Promise<Feature[]> {
  const res = await fetch(`${env.ADDRESS_SEARCH_URL}?${params}`, {
    headers: { 'User-Agent': 'vega-backend/1.0' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return ((await res.json()) as { features: Feature[] }).features;
}

/** Where a typed place is; cities count too. null = not found, or the service does not answer */
export async function findPosition(query: string): Promise<Position | null> {
  try {
    const [best] = await load(new URLSearchParams({ q: query, limit: '1', lang: 'en' }));
    if (!best) return null;
    const [longitude, latitude] = best.geometry.coordinates;
    return { latitude, longitude };
  } catch (err) {
    console.error('[address search] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** One question to the service; `degrees` is how far from `near` a result may be (1 = about 70 miles) */
async function ask(query: string, near?: Position, degrees = 1): Promise<FoundAddress[] | null> {
  const params = new URLSearchParams({ q: query, limit: '12', lang: 'en' });
  // Rounded to about a mile: enough to sort by distance, without giving away where the customer is
  if (near) {
    params.set('lat', near.latitude.toFixed(2));
    params.set('lon', near.longitude.toFixed(2));
    const west = Math.max(-180, near.longitude - degrees), east = Math.min(180, near.longitude + degrees);
    const south = Math.max(-90, near.latitude - degrees), north = Math.min(90, near.latitude + degrees);
    params.set('bbox', [west, south, east, north].map((n) => n.toFixed(2)).join(','));
  }
  const key = params.toString().toLowerCase();
  const before = kept.get(key);
  if (before && before.until > Date.now()) return before.found;
  try {
    const found = toAddresses(await load(params), query);
    kept.delete(key);
    if (kept.size >= KEEP_MAX) kept.delete(kept.keys().next().value!);
    kept.set(key, { until: Date.now() + KEEP_MS, found });
    return found;
  } catch (err) {
    console.error('[address search] failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
