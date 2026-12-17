type RepairRow = { uuid: string; address: string; neighborhood: string };
type Coordinates = { latitude: number; longitude: number };
type RepairDependencies = {
  getPage: (after: string | undefined, limit: number) => Promise<RepairRow[]>;
  geocode: (address: string, neighborhood: string) => Promise<Coordinates>;
  update: (uuid: string, expectedAddress: string, address: string, latitude: number, longitude: number) => Promise<boolean>;
};

async function geocodeAddress(address: string, neighborhood: string, apiKey: string): Promise<Coordinates> {
  const params = new URLSearchParams({
    address: [address, neighborhood, "Barcelona, España"].filter(Boolean).join(", "),
    region: "es",
    components: "country:ES",
    key: apiKey,
  });
  const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Geocoding HTTP ${response.status}`);
  const result = await response.json();
  const point = result.results?.[0]?.geometry?.location;
  if (result.status !== "OK" || !Number.isFinite(point?.lat) || !Number.isFinite(point?.lng)) {
    throw new Error(`Geocoding did not return coordinates (${result.status ?? "invalid result"})`);
  }
  return { latitude: point.lat, longitude: point.lng };
}

export async function repairPropertyGeocoding({ getPage, geocode, update }: RepairDependencies, dryRun: boolean, pageSize = 100) {
  const summary = {
    dryRun, attempted: 0, updated: 0, failed: 0, skipped: 0, wouldUpdate: 0,
    failures: [] as Array<{ uuid: string; error: string }>,
  };
  let after: string | undefined;
  for (;;) {
    const page = await getPage(after, pageSize);
    for (const property of page) {
      summary.attempted++;
      try {
        const address = property.address.replace(/\s+\d+-\d+$/, "").trim();
        const { latitude, longitude } = await geocode(address, property.neighborhood);
        if (dryRun) {
          summary.wouldUpdate++;
        } else if (await update(property.uuid, property.address, address, latitude, longitude)) {
          summary.updated++;
        } else {
          summary.skipped++;
        }
      } catch (error) {
        summary.failed++;
        summary.failures.push({ uuid: property.uuid, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (page.length < pageSize) return summary;
    after = page[page.length - 1].uuid;
  }
}

export async function fixPropertyGeocodingData(dryRun: boolean) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) throw new Error("Google Maps server key not configured");
  const { storage } = await import("../storage");
  return repairPropertyGeocoding({
    getPage: (after, limit) => storage.getPropertiesForGeocoding(after, limit),
    geocode: (address, neighborhood) => geocodeAddress(address, neighborhood, apiKey),
    update: (uuid, expectedAddress, address, latitude, longitude) =>
      storage.updatePropertyAddress(uuid, expectedAddress, address, latitude, longitude),
  }, dryRun);
}
