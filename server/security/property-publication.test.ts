import assert from "node:assert/strict";
import test from "node:test";
import { isPublicProperty, publicPropertyDto } from "./property-publication";

test("legacy listings are grandfathered only if active and not drafts", () => {
  const legacy = { isActive: true, isDraft: false, moderationRevision: null, moderationStatus: "pending" };
  assert.equal(isPublicProperty(legacy), true);
  assert.equal(isPublicProperty({ ...legacy, isDraft: true }), false);
  assert.equal(isPublicProperty({ ...legacy, isActive: false }), false);
  assert.equal(isPublicProperty({ ...legacy, moderationRevision: "revision" }), false);
  assert.equal(isPublicProperty({ ...legacy, moderationRevision: "revision", moderationStatus: "approved" }), true);
});

test("public property DTO hides precise locations and excludes private fields", () => {
  const property = {
    address: "Private street 1", neighborhood: "Eixample", latitude: 41.39, longitude: 2.16,
    hideAddress: true, streetName: "Private street", streetNumber: "1", puerta: "A",
    escalera: "B", planta: "2", moderationReason: "Internal note", clientId: 42,
  };
  const hidden = publicPropertyDto(property);
  assert.equal(hidden.address, property.neighborhood);
  assert.equal(hidden.latitude, null);
  assert.equal(hidden.longitude, null);
  for (const key of ["streetName", "streetNumber", "puerta", "escalera", "planta", "moderationReason", "clientId"]) {
    assert.equal(Object.hasOwn(hidden, key), false);
  }
  const visible = publicPropertyDto({ ...property, hideAddress: false });
  assert.equal(visible.address, property.address);
  assert.equal(visible.latitude, property.latitude);
  assert.equal(visible.longitude, property.longitude);
});
