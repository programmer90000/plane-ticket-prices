const ACCESS_TOKEN = "";

if (!ACCESS_TOKEN) {
  console.error("Error: Please set the DUFFEL_ACCESS_TOKEN environment variable.");
  process.exit(1);
}

async function searchFlights() {
  const url = "https://api.duffel.com/air/offer_requests?return_offers=true";

  const body = {
    data: {
      slices: [
        {
          origin: "LHR",
          destination: "JFK",
          departure_date: "2027-08-15" // Ensure this is a future date
        }
      ],
      passengers: [{ type: "adult" }],
      cabin_class: "economy"
    }
  };

  try {
    console.log("Searching for flights...");

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Duffel-Version": "v2"
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      // Try to read the error body from Duffel for a useful message
      const errorData = await response.json().catch(() => null);
      console.error(`HTTP Error: ${response.status}`);
      if (errorData) console.error(JSON.stringify(errorData, null, 2));
      return;
    }

    const json = await response.json();

    // Display the raw JSON response
    console.log("--- Raw JSON Response ---");
    console.log(JSON.stringify(json, null, 2));

    // Optional: Log a quick summary
    if (json.data && json.data.offers) {
      console.log(`\nFound ${json.data.offers.length} offers.`);
    }

  } catch (error) {
    console.error("Network or parsing error:", error);
  }
}

searchFlights();
