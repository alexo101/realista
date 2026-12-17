import assert from "node:assert/strict";
import test from "node:test";
import { createDescriptionLimiter, descriptionInput } from "./description-generation";

test("description input is bounded while supporting numeric form values", () => {
  const input = { propertyType: "Vivienda", operationType: "Venta", neighborhood: "Eixample", price: "42" };
  assert.equal(descriptionInput.parse(input).price, 42);
  assert.equal(descriptionInput.safeParse({ ...input, neighborhood: "x".repeat(161) }).success, false);
  assert.equal(descriptionInput.safeParse({ ...input, features: Array(41).fill("Balcón") }).success, false);
  assert.equal(descriptionInput.safeParse({ ...input, size: {} }).success, false);
});

test("description quotas are isolated per user and reset after a minute", () => {
  const take = createDescriptionLimiter(2);
  assert.equal(take(1, 0), 0);
  assert.equal(take(1, 1), 0);
  assert.equal(take(1, 2), 60);
  assert.equal(take(2, 2), 0);
  assert.equal(take(1, 59_999), 1);
  assert.equal(take(1, 60_000), 0);
});
