import assert from "node:assert/strict";
import test from "node:test";
import { geocodeAddress, repairPropertyGeocoding } from "./fix-property-geocoding";

test("geocoding repair pages by UUID and reports lookup and update failures", async () => {
  const cursors: Array<string | undefined> = [];
  const writes: unknown[][] = [];
  const rows = ["a", "b", "c", "d"].map(uuid => ({ uuid, address: "Carrer 12 3-2", neighborhood: uuid }));
  const result = await repairPropertyGeocoding({
    getPage: async (cursor, limit) => {
      cursors.push(cursor);
      const start = cursor ? rows.findIndex(row => row.uuid === cursor) + 1 : 0;
      return rows.slice(start, start + limit);
    },
    geocode: async (address, neighborhood) => {
      assert.equal(address, "Carrer 12");
      if (neighborhood === "b") throw new Error("No location");
      return { latitude: 41.4, longitude: 2.1 };
    },
    update: async (...args) => {
      if (args[0] === "c") throw new Error("No row");
      if (args[0] === "d") return false;
      writes.push(args);
      return true;
    },
  }, false, 2);
  assert.deepEqual(cursors, [undefined, "b", "d"]);
  assert.deepEqual(writes, [["a", "Carrer 12 3-2", "Carrer 12", 41.4, 2.1]]);
  assert.deepEqual(result, { dryRun: false, attempted: 4, updated: 1, failed: 2, skipped: 1, wouldUpdate: 0,
    failures: [{ uuid: "b", error: "No location" }, { uuid: "c", error: "No row" }] });
});

test("geocoding dry run resolves coordinates without writing", async () => {
  const result = await repairPropertyGeocoding({
    getPage: async () => [{ uuid: "a", address: "Carrer 12", neighborhood: "Centre" }],
    geocode: async () => ({ latitude: 41.4, longitude: 2.1 }),
    update: async () => assert.fail("dry run must not write"),
  }, true);
  assert.deepEqual(result, { dryRun: true, attempted: 1, updated: 0, failed: 0, skipped: 0, wouldUpdate: 1, failures: [] });
});

test("geocoding uses the listing locality and skips a partial match", async () => {
  const result = await repairPropertyGeocoding({
    getPage: async () => [{ uuid: "a", address: "Calle Mayor 1", neighborhood: "Centro", city: "Madrid", locality: "Madrid" }],
    geocode: (address, neighborhood, city, locality) => geocodeAddress(address, neighborhood, city, locality, "test", async input => {
      assert.equal(new URL(String(input)).searchParams.get("address"), "Calle Mayor 1, Centro, Madrid, España");
      return Response.json({ status: "OK", results: [{ partial_match: true, geometry: { location: { lat: 40, lng: -3 } } }] });
    }),
    update: async () => assert.fail("partial matches must not write"),
  }, false);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.updated, 0);
});
