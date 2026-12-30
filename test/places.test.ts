// Address suggestions against a stand-in for the address service: nothing is sent to the internet.
import { it } from 'node:test';
import assert from 'node:assert/strict';

it('suggests addresses a cleaner can go to', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL ??= 'postgresql://unused';
  process.env.JWT_ACCESS_SECRET ??= 'test-secret-test-secret-test-secret-12';
  const { buildApp } = await import('../src/app');
  const app = await buildApp();
  t.after(() => app.close());
  t.mock.method(console, 'error', () => undefined);

  const place = (properties: object) => ({ geometry: { coordinates: [-73.98, 40.75] }, properties: { city: 'New York', state: 'New York', postcode: '10118', ...properties } });
  const calls: URL[] = [];
  let answer: () => Response = () => Response.json({
    features: [
      place({ type: 'house', housenumber: '350', street: '5th Avenue', name: 'Empire State Building' }),
      place({ type: 'house', housenumber: '350', street: '5th Avenue', name: 'Some tower' }), // the same address
      place({ type: 'house', housenumber: '12', street: '5th Avenue' }), // another number than typed
      place({ type: 'street', name: '5th Avenue', postcode: '10001' }), // the house is not on the map
      place({ type: 'city', name: 'New York' }),
    ],
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(new URL(url));
    return answer();
  });
  const search = async (query: string) => {
    const r = await app.inject({ method: 'GET', url: `/api/v1/places/search?${query}` });
    return { status: r.statusCode, body: r.json() };
  };

  const first = await search('q=350 5th&latitude=40.748817&longitude=-73.985428');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, {
    available: true,
    addresses: [
      { line: '350 5th Avenue', area: 'New York, New York 10118', city: 'New York', state: 'New York', pincode: '10118', latitude: 40.75, longitude: -73.98 },
      { line: '350 5th Avenue', area: 'New York, New York 10001', city: 'New York', state: 'New York', pincode: '10001', latitude: 40.75, longitude: -73.98 },
    ],
  });
  // only a rough position leaves the server, and the same question is asked once
  assert.equal(calls[0].searchParams.get('lat'), '40.75');
  await search('q=350 5th&latitude=40.748817&longitude=-73.985428');
  assert.equal(calls.length, 1);

  // looks only around the customer; a village without streets is an address; a building is found by its name
  assert.equal(calls[0].searchParams.get('bbox'), '-74.99,39.75,-72.99,41.75');
  calls.length = 0;
  const wide: URL[] = [];
  answer = () => {
    if (calls.length === 1) return Response.json({ features: [] }); // nothing close: the wider region is asked
    wide.push(calls[1]);
    return Response.json({
      features: [
        place({ type: 'district', name: 'Suhlar', city: 'Patiala', county: 'Patiala Tahsil', state: 'Punjab', postcode: '147001' }),
        place({ type: 'city', osm_value: 'village', name: 'Sular', city: undefined, county: 'Dirba Tahsil', state: 'Punjab', postcode: undefined }),
        place({ type: 'city', osm_value: 'city', name: 'Patiala', city: undefined, state: 'Punjab' }),
        place({ type: 'house', name: 'Kala Bhawan', street: 'Rajpura Road', city: 'Patiala', state: 'Punjab', postcode: '147002' }),
      ],
    });
  };
  const village = await search('q=sular&latitude=30.3&longitude=76.4');
  assert.deepEqual(village.body.addresses.map((a: { line: string; area: string }) => [a.line, a.area]), [
    ['Suhlar', 'Patiala, Punjab 147001'],
    ['Sular', 'Dirba, Punjab'],
    ['Kala Bhawan, Rajpura Road', 'Patiala, Punjab 147002'],
  ]);
  assert.equal(wide[0].searchParams.get('bbox'), '71.40,25.30,81.40,35.30');

  // a service area can be a whole city
  answer = () => Response.json({ features: [place({ type: 'city', osm_value: 'city', name: 'San Diego' })] });
  const position = async () => (await app.inject({ method: 'GET', url: '/api/v1/places/position?q=San Diego, CA' })).json();
  assert.deepEqual(await position(), { position: { latitude: 40.75, longitude: -73.98 } });
  answer = () => Response.json({ features: [] });
  assert.deepEqual(await position(), { position: null });
  answer = () => new Response('busy', { status: 503 });
  assert.deepEqual(await position(), { position: null });

  assert.equal((await search('q=ab')).status, 400);
  answer = () => new Response('busy', { status: 503 });
  assert.deepEqual((await search('q=main street')).body, { available: false, addresses: [] });
  answer = () => Response.json({ features: [] });
  assert.deepEqual((await search('q=main street')).body, { available: true, addresses: [] }); // a failure is not remembered
});
