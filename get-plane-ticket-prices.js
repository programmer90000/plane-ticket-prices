const http = require('http');

const ACCESS_TOKEN = ""
const MAX_DAYS = 7; // cap the range to stay well within Duffel's rate limit

// Build a list of YYYY-MM-DD strings from start to end inclusive
function dateRange(startISO, endISO) {
  const dates = [];
  const cur = new Date(startISO + 'T00:00:00Z');
  const end = new Date(endISO + 'T00:00:00Z');

  if (isNaN(cur) || isNaN(end) || end < cur) return dates;

  while (cur <= end && dates.length < MAX_DAYS) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

// Search a single day and return a trimmed list of offers
async function searchOneDay(origin, destination, date, maxConnections, passengers) {
  const body = {
    data: {
      slices: [{ origin, destination, departure_date: date }],
      passengers: passengers,
      cabin_class: 'economy',
      max_connections: maxConnections,
    },
  };

  const response = await fetch(
    'https://api.duffel.com/air/offer_requests?return_offers=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'Duffel-Version': 'v2',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    }
  );

  const data = await response.json();

  // Accept any 2xx (Duffel returns 201 for offer_requests.create)
  if (response.status < 200 || response.status >= 300) {
    const msg = data.errors?.[0]?.message || `HTTP ${response.status}`;
    throw new Error(msg);
  }

  return {
    live_mode: data.data?.live_mode,
    request_id: data.data?.id,
    max_connections: body.data.max_connections,
    passenger_types: body.data.passengers.map(p => p.type || `age_${p.age}`),
    offers: (data.data?.offers || []).map(o => {
      const slice = o.slices?.[0];
      const segs = slice?.segments || [];
      
      // Extract baggage info from the first segment's passenger data
      const firstSegPassenger = segs[0]?.passengers?.[0];
      const baggage = firstSegPassenger?.baggages || [];

      // Build a list of segment details (flight numbers, aircraft, airports)
      const segmentDetails = segs.map(seg => ({
        operating_carrier: seg.operating_carrier?.name || seg.marketing_carrier?.name || 'Unknown',
        flight_number: seg.operating_carrier_flight_number || seg.marketing_carrier_flight_number || 'N/A',
        aircraft: seg.aircraft?.name || 'Unknown',
        origin: seg.origin?.iata_code,
        origin_name: seg.origin?.name,
        origin_city: seg.origin?.city_name,
        destination: seg.destination?.iata_code,
        destination_name: seg.destination?.name,
        destination_city: seg.destination?.city_name,
        departing_at: seg.departing_at,
        arriving_at: seg.arriving_at,
      }));

      return {
        id: o.id,
        date,
        price: o.total_amount,
        currency: o.total_currency,
        airline: o.owner?.name || 'Unknown',
        expires: o.expires_at,
        depart: segs[0]?.departing_at || null,
        arrive: segs[segs.length - 1]?.arriving_at || null,
        segments: segs.length,
        origin: segs[0]?.origin?.iata_code || null,
        destination: segs[segs.length - 1]?.destination?.iata_code || null,
        segment_details: segmentDetails,
        baggage: baggage,
      };
    }),
  };
}

// Parse passengers from query params: adults, children (ages), infants
function parsePassengers(url) {
  const adults = Math.max(1, parseInt(url.searchParams.get('adults') || '1', 10) || 1);
  const childrenAges = (url.searchParams.get('children_ages') || '')
    .split(',')
    .map(s => parseInt(s.trim(), 10))
    .filter(n => !isNaN(n) && n >= 2 && n <= 17);
  const infants = Math.max(0, parseInt(url.searchParams.get('infants') || '0', 10) || 0);

  const passengers = [];
  for (let i = 0; i < adults; i++) passengers.push({ type: 'adult' });
  for (const age of childrenAges) passengers.push({ age });
  for (let i = 0; i < infants; i++) passengers.push({ age: 1 });

  // Duffel limits: max 9 passengers per request
  if (passengers.length > 9) {
    throw new Error('Total passengers cannot exceed 9');
  }
  return passengers;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/api/search' && req.method === 'GET') {
    const origin = (url.searchParams.get('origin') || '').toUpperCase().trim();
    const destination = (url.searchParams.get('destination') || '').toUpperCase().trim();
    const startDate = url.searchParams.get('start_date');
    const endDate = url.searchParams.get('end_date');

    // Validate inputs before hitting Duffel
    if (!origin || origin.length !== 3) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'origin must be a 3-letter IATA code' }));
    }
    if (!destination || destination.length !== 3) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'destination must be a 3-letter IATA code' }));
    }
    if (!startDate || !endDate) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'start_date and end_date are required (YYYY-MM-DD)' }));
    }

    // Parse max_connections (0 = direct only, 1 = up to 1 stop, 2 = up to 2 stops)
    let maxConnections = parseInt(url.searchParams.get('max_connections') || '1', 10);
    if (isNaN(maxConnections) || maxConnections < 0 || maxConnections > 2) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'max_connections must be 0, 1, or 2' }));
    }

    // Parse passengers
    let passengers;
    try {
      passengers = parsePassengers(url);
    } catch (e) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: e.message }));
    }

    const dates = dateRange(startDate, endDate);
    if (!dates.length) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Invalid date range (end must be >= start)' }));
    }

    try {
      const results = await Promise.allSettled(
        dates.map(d => searchOneDay(origin, destination, d, maxConnections, passengers))
      );

      const offers = [];
      const failed = [];
      let liveMode = null;
      let requestId = null;

      results.forEach((r, i) => {
        if (r.status === 'fulfilled') {
          offers.push(...r.value.offers);
          liveMode = r.value.live_mode;
          requestId = requestId || r.value.request_id;
        } else {
          failed.push({ date: dates[i], error: r.reason.message });
        }
      });

      offers.sort((a, b) => parseFloat(a.price) - parseFloat(b.price));

      res.end(JSON.stringify({
        live_mode: liveMode,
        request_id: requestId,
        origin,
        destination,
        dates,
        max_connections: maxConnections,
        passenger_types: passengers.map(p => p.type || `age_${p.age}`),
        offers: offers.slice(0, 100),
        count: offers.length,
        failed,
      }));
    } catch (e) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: e.message }));
    }
  } else {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  }
});

server.listen(3000, () => {
  console.log('Backend on http://localhost:3000');
  console.log('GET /api/search?origin=LHR&destination=DXB&start_date=2026-12-15&end_date=2026-12-17&max_connections=1&adults=2');
});
