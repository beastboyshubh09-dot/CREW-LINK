import { extractCoordinates } from './location.js';

const DEFAULT_NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const DEFAULT_INDIA_POST_URL = 'https://api.postalpincode.in/pincode';
const INDIAN_PINCODE_REGEX = /^[1-9]\d{5}$/;

let lastNominatimRequest = 0;
let nominatimQueue = Promise.resolve();

export function validateIndianPincode(rawValue) {
  const pincode = String(rawValue ?? '').trim();
  if (!pincode) {
    return { valid: false, pincode: '', error: 'Enter a 6-digit Indian PIN code.' };
  }
  if (!INDIAN_PINCODE_REGEX.test(pincode)) {
    return {
      valid: false,
      pincode,
      error: 'Enter a valid 6-digit Indian PIN code (for example, 560038).'
    };
  }
  return { valid: true, pincode, error: '' };
}

export function isIndianPincode(rawValue) {
  return INDIAN_PINCODE_REGEX.test(String(rawValue ?? '').trim());
}

async function fetchWithTimeout(url, { fetchImpl = fetch, timeoutMs = 8000, headers } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const requestHeaders = {
    ...(typeof window === 'undefined' ? { 'User-Agent': 'CrewLink-Geocoder/1.0' } : {}),
    ...headers
  };
  try {
    return await fetchImpl(url, {
      ...(Object.keys(requestHeaders).length ? { headers: requestHeaders } : {}),
      signal: controller.signal
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('Location lookup timed out. Check your connection and try again.');
      timeoutError.code = 'TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function createNominatimFetcher({ fetchImpl = fetch, rateLimitMs = 1100, timeoutMs = 8000 } = {}) {
  return function fetchNominatim(url) {
    if (rateLimitMs <= 0) {
      return fetchWithTimeout(url, { fetchImpl, timeoutMs });
    }
    const request = nominatimQueue.then(async () => {
      const waitMs = Math.max(0, rateLimitMs - (Date.now() - lastNominatimRequest));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      lastNominatimRequest = Date.now();
      return fetchWithTimeout(url, { fetchImpl, timeoutMs });
    });
    nominatimQueue = request.then(() => undefined, () => undefined);
    return request;
  };
}

function parseNominatimResult(result, fallbackPincode = '') {
  if (!result || typeof result !== 'object') return null;
  const coords = extractCoordinates({ lat: result.lat, lng: result.lon });
  if (!coords) return null;
  const parts = result.address || {};
  const city = parts.city
    || parts.town
    || parts.village
    || parts.municipality
    || parts.county
    || parts.state_district
    || parts.suburb
    || '';
  return {
    lat: coords.lat,
    lng: coords.lng,
    address: result.display_name || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`,
    city,
    state: parts.state || '',
    pincode: parts.postcode || fallbackPincode || ''
  };
}

async function queryNominatimSearch(paramsObj, { nominatimUrl = DEFAULT_NOMINATIM_URL, nominatimFetch }) {
  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '1',
    addressdetails: '1',
    countrycodes: 'in',
    ...paramsObj
  });
  const baseUrl = nominatimUrl.replace(/\/$/, '');
  const response = await nominatimFetch(`${baseUrl}/search?${params}`);
  if (!response.ok) {
    const err = new Error('Address lookup service is unavailable.');
    err.code = 'HTTP_ERROR';
    throw err;
  }
  const raw = await response.json();
  const first = Array.isArray(raw) ? raw[0] : null;
  return parseNominatimResult(first, paramsObj.postalcode || '');
}

async function queryIndiaPost(pincode, { indiaPostUrl = DEFAULT_INDIA_POST_URL, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const baseUrl = indiaPostUrl.replace(/\/$/, '');
  const response = await fetchWithTimeout(`${baseUrl}/${encodeURIComponent(pincode)}`, {
    fetchImpl,
    timeoutMs
  });
  if (!response.ok) {
    const err = new Error('PIN code directory is unavailable.');
    err.code = 'HTTP_ERROR';
    throw err;
  }
  const data = await response.json();
  const entry = Array.isArray(data) ? data[0] : data;
  if (!entry || entry.Status !== 'Success' || !Array.isArray(entry.PostOffice) || !entry.PostOffice.length) {
    return { found: false, postOffice: null };
  }
  const po = entry.PostOffice[0];
  return {
    found: true,
    postOffice: {
      name: po.Name || '',
      block: po.Block && po.Block !== 'NA' ? po.Block : '',
      taluk: po.Taluk && po.Taluk !== 'NA' ? po.Taluk : '',
      district: po.District || '',
      state: po.State || ''
    }
  };
}

export async function lookupIndianPincode(rawPincode, options = {}) {
  const validation = validateIndianPincode(rawPincode);
  if (!validation.valid) {
    throw new Error(validation.error);
  }
  const { pincode } = validation;
  const {
    fetchImpl = fetch,
    nominatimUrl = DEFAULT_NOMINATIM_URL,
    indiaPostUrl = DEFAULT_INDIA_POST_URL,
    timeoutMs = 8000,
    rateLimitMs = typeof window === 'undefined' ? 0 : 1100
  } = options;

  const nominatimFetch = options.nominatimFetch || createNominatimFetcher({ fetchImpl, rateLimitMs, timeoutMs });

  const [indiaPostSettlement, postalNominatimSettlement] = await Promise.allSettled([
    queryIndiaPost(pincode, { indiaPostUrl, fetchImpl, timeoutMs }),
    queryNominatimSearch({ postalcode: pincode }, { nominatimUrl, nominatimFetch })
  ]);

  const indiaPostOk = indiaPostSettlement.status === 'fulfilled';
  const postalNominatimOk = postalNominatimSettlement.status === 'fulfilled';
  const indiaPost = indiaPostOk ? indiaPostSettlement.value : null;
  let geo = postalNominatimOk ? postalNominatimSettlement.value : null;

  // If structured postalcode geocoding returned no coordinates, geocode the verified India Post locality
  if (!geo && indiaPost?.found && indiaPost.postOffice) {
    const { name, block, taluk, district, state } = indiaPost.postOffice;
    const cleanName = String(name || '').replace(/\([^)]*\)/g, '').trim();
    const localityQueries = [
      [cleanName, district, state, 'India'].filter(Boolean).join(', '),
      [block || taluk || district, state, 'India'].filter(Boolean).join(', ')
    ].filter(Boolean);

    for (const q of localityQueries) {
      try {
        const candidate = await queryNominatimSearch({ q }, { nominatimUrl, nominatimFetch });
        if (candidate) {
          geo = candidate;
          break;
        }
      } catch (error) {
        if (error?.code === 'TIMEOUT') throw error;
      }
    }
  }

  if (geo) {
    const po = indiaPost?.postOffice;
    const city = po?.district || po?.block || po?.taluk || geo.city || '';
    const state = po?.state || geo.state || '';
    const address = po
      ? [po.name, po.district, po.state, pincode, 'India'].filter(Boolean).join(', ')
      : geo.address;
    return {
      lat: geo.lat,
      lng: geo.lng,
      address,
      city,
      state,
      pincode,
      postOffice: po?.name || ''
    };
  }

  if (indiaPost?.found && indiaPost.postOffice) {
    const label = [indiaPost.postOffice.name, indiaPost.postOffice.district, indiaPost.postOffice.state]
      .filter(Boolean)
      .join(', ');
    throw new Error(
      `PIN code ${pincode}${label ? ` (${label})` : ''} has no usable map coordinates. Pin your exact location on the map.`
    );
  }

  const errors = [indiaPostSettlement, postalNominatimSettlement]
    .filter((s) => s.status === 'rejected')
    .map((s) => s.reason);

  if (errors.some((err) => err?.code === 'TIMEOUT')) {
    throw new Error('PIN code lookup timed out. Check your connection and try again.');
  }

  if (!indiaPostOk && !postalNominatimOk) {
    throw new Error('PIN code lookup service is unavailable right now. Check your connection or pin the location on the map.');
  }

  if (indiaPostOk && !indiaPost.found && !postalNominatimOk) {
    throw new Error(`No location found for PIN code ${pincode}. Check the 6-digit PIN code and try again.`);
  }

  throw new Error(`No location found for PIN code ${pincode}. Check the 6-digit PIN code and try again.`);
}

export async function lookupIndianAddress(query, options = {}) {
  const trimmed = String(query ?? '').trim();
  if (!trimmed) {
    throw new Error('Enter an Indian area, city, or 6-digit PIN code.');
  }
  if (isIndianPincode(trimmed)) {
    return lookupIndianPincode(trimmed, options);
  }

  const {
    fetchImpl = fetch,
    nominatimUrl = DEFAULT_NOMINATIM_URL,
    timeoutMs = 8000,
    rateLimitMs = typeof window === 'undefined' ? 0 : 1100
  } = options;
  const nominatimFetch = options.nominatimFetch || createNominatimFetcher({ fetchImpl, rateLimitMs, timeoutMs });
  return queryNominatimSearch({ q: trimmed }, { nominatimUrl, nominatimFetch });
}

export async function reverseLookupIndianAddress(coords, options = {}) {
  const valid = extractCoordinates(coords);
  if (!valid) throw new Error('Invalid coordinates for address lookup.');

  const {
    fetchImpl = fetch,
    nominatimUrl = DEFAULT_NOMINATIM_URL,
    timeoutMs = 8000,
    rateLimitMs = typeof window === 'undefined' ? 0 : 1100
  } = options;
  const nominatimFetch = options.nominatimFetch || createNominatimFetcher({ fetchImpl, rateLimitMs, timeoutMs });
  const params = new URLSearchParams({
    format: 'jsonv2',
    lat: String(valid.lat),
    lon: String(valid.lng),
    addressdetails: '1'
  });
  const baseUrl = nominatimUrl.replace(/\/$/, '');
  const response = await nominatimFetch(`${baseUrl}/reverse?${params}`);
  if (!response.ok) {
    throw new Error('Address lookup service is unavailable.');
  }
  const raw = await response.json();
  return parseNominatimResult(raw);
}
