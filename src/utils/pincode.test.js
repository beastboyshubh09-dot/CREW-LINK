import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupIndianPincode, validateIndianPincode } from './pincode.js';

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    }
  };
}

test('validateIndianPincode rejects empty and invalid PIN codes', () => {
  assert.deepEqual(validateIndianPincode(''), {
    valid: false,
    pincode: '',
    error: 'Enter a 6-digit Indian PIN code.'
  });
  assert.deepEqual(validateIndianPincode('   '), {
    valid: false,
    pincode: '',
    error: 'Enter a 6-digit Indian PIN code.'
  });
  for (const invalid of ['12345', '1234567', '012345', '56003a', 'abc']) {
    const res = validateIndianPincode(invalid);
    assert.equal(res.valid, false, `Expected ${invalid} to be invalid`);
    assert.match(res.error, /valid 6-digit Indian PIN code/);
  }
  assert.deepEqual(validateIndianPincode(' 560038 '), {
    valid: true,
    pincode: '560038',
    error: ''
  });
});

test('lookupIndianPincode resolves valid 6-digit PIN code with address and coordinates', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('postalpincode.in/pincode/560038')) {
      return jsonResponse([
        {
          Status: 'Success',
          PostOffice: [{ Name: 'Indiranagar (Bangalore)', District: 'Bangalore', State: 'Karnataka', Block: 'Bengaluru East' }]
        }
      ]);
    }
    if (url.includes('postalcode=560038')) {
      return jsonResponse([
        {
          lat: '12.9797342',
          lon: '77.6416716',
          display_name: '560038, Indiranagar, Bengaluru, Karnataka, India',
          address: { city: 'Bengaluru', state: 'Karnataka', postcode: '560038' }
        }
      ]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await lookupIndianPincode('560038', { fetchImpl, rateLimitMs: 0 });
  assert.equal(result.pincode, '560038');
  assert.equal(result.city, 'Bangalore');
  assert.equal(result.state, 'Karnataka');
  assert.equal(result.lat, 12.9797342);
  assert.equal(result.lng, 77.6416716);
  assert.match(result.address, /Indiranagar/);
});

test('lookupIndianPincode rejects empty and invalid PIN codes before making network requests', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse([]);
  };

  await assert.rejects(() => lookupIndianPincode('', { fetchImpl }), /Enter a 6-digit Indian PIN code/);
  await assert.rejects(() => lookupIndianPincode('000123', { fetchImpl }), /valid 6-digit Indian PIN code/);
  assert.equal(called, false);
});

test('lookupIndianPincode surfaces API failure without hardcoding fallback coordinates', async () => {
  const fetchImpl = async () => jsonResponse({}, { ok: false, status: 503 });
  await assert.rejects(
    () => lookupIndianPincode('560038', { fetchImpl, rateLimitMs: 0 }),
    /unavailable/
  );
});

test('lookupIndianPincode surfaces timeout on slow response', async () => {
  const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });

  await assert.rejects(
    () => lookupIndianPincode('560038', { fetchImpl, timeoutMs: 25, rateLimitMs: 0 }),
    /timed out/
  );
});

test('lookupIndianPincode rejects valid PIN code when no usable coordinates exist (never invents lat/lng)', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('postalpincode.in/pincode/799999')) {
      return jsonResponse([
        {
          Status: 'Success',
          PostOffice: [{ Name: 'Remote Branch', District: 'Unmapped District', State: 'Tripura', Block: 'NA' }]
        }
      ]);
    }
    if (url.includes('nominatim')) {
      return jsonResponse([{ lat: null, lon: null }]);
    }
    return jsonResponse([]);
  };

  await assert.rejects(
    () => lookupIndianPincode('799999', { fetchImpl, rateLimitMs: 0 }),
    /no usable map coordinates/
  );
});

test('lookupIndianPincode reports non-existent 6-digit PIN code cleanly', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('postalpincode.in/pincode/999999')) {
      return jsonResponse([{ Status: 'Error', PostOffice: null }]);
    }
    return jsonResponse([]);
  };

  await assert.rejects(
    () => lookupIndianPincode('999999', { fetchImpl, rateLimitMs: 0 }),
    /No location found for PIN code 999999/
  );
});
