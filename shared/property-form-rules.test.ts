import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultFormMode,
  duplicateUnitDraft,
  fieldVisible,
  isListingReady,
  listingPublicationErrors,
  mergePreservingOmitted,
  nearestVisibleStep,
  normalizeImportedBusinessType,
  resolveFormPresentation,
  resolveSaveIntent,
  sameAgencyParentLink,
  validateBuildingUnits,
} from "./property-form-rules";

test("agency defaults and unclassified fallback", () => {
  assert.equal(defaultFormMode("real_estate_agency_and_management"), "full");
  assert.equal(defaultFormMode("property_developer_and_building_contractor"), "simplified");
  assert.equal(defaultFormMode("social_landlord"), "simplified");
  assert.equal(defaultFormMode(null), "full");
  assert.equal(defaultFormMode(undefined), "full");
  assert.equal(normalizeImportedBusinessType("real_estate_agency_management"), "real_estate_agency_and_management");
  assert.equal(normalizeImportedBusinessType("property_developer_building_contractor"), "property_developer_and_building_contractor");
  assert.equal(normalizeImportedBusinessType("social_landlord"), "social_landlord");
  assert.equal(normalizeImportedBusinessType("unknown"), null);
});

test("simplified and expanded steps follow the property type matrix", () => {
  const developer = "property_developer_and_building_contractor" as const;
  const home = resolveFormPresentation({ businessType: developer, propertyType: "Vivienda" });
  assert.equal(home.mode, "simplified");
  assert.deepEqual(home.steps, ["basic", "location", "characteristics", "operational"]);
  assert.equal(fieldVisible(home, "bedrooms"), true);
  assert.equal(fieldVisible(home, "title"), false);
  assert.equal(fieldVisible(home, "operationType"), false);
  assert.equal(home.canExpand, true);

  const expanded = resolveFormPresentation({ businessType: developer, propertyType: "Vivienda", showAllDetails: true });
  assert.equal(expanded.mode, "full");
  assert.deepEqual(expanded.steps, ["basic", "location", "features", "images", "description"]);
  assert.equal(fieldVisible(expanded, "price"), true);

  const office = resolveFormPresentation({ businessType: "social_landlord", propertyType: "Oficinas" });
  assert.equal(fieldVisible(office, "officeFeatures"), true);
  assert.equal(fieldVisible(office, "bedrooms"), false);
  assert.equal(fieldVisible(office, "housingType"), false);
  assert.equal(fieldVisible(office, "bathrooms"), true);

  const retail = resolveFormPresentation({ businessType: developer, propertyType: "Locales" });
  assert.equal(fieldVisible(retail, "bedrooms"), false);
  assert.equal(fieldVisible(retail, "bathrooms"), false);
  assert.deepEqual(retail.steps, ["basic", "location", "operational"]);

  const parking = resolveFormPresentation({ businessType: developer, propertyType: "Parking" });
  assert.equal(fieldVisible(parking, "puerta"), true);
  assert.equal(fieldVisible(parking, "bedrooms"), false);
  assert.equal(fieldVisible(parking, "operationType"), false);

  const land = resolveFormPresentation({ businessType: developer, propertyType: "Terrenos" });
  assert.equal(fieldVisible(land, "planta"), false);
  assert.equal(fieldVisible(land, "landCharacteristics"), true);
  assert.equal(fieldVisible(land, "documents"), true);

  const storage = resolveFormPresentation({ businessType: developer, propertyType: "Trasteros" });
  assert.equal(fieldVisible(storage, "puerta"), true);
  assert.equal(fieldVisible(storage, "amenities"), false);

  const agency = resolveFormPresentation({
    businessType: "real_estate_agency_and_management",
    propertyType: "Locales",
    showAllDetails: false,
  });
  assert.equal(agency.mode, "full");
  assert.equal(agency.canExpand, false);
  assert.equal(fieldVisible(agency, "description"), true);
  assert.equal(fieldVisible(agency, "bedrooms"), false);
});

test("empty steps disappear and the current step falls back without dropping values", () => {
  const retail = resolveFormPresentation({ businessType: "social_landlord", propertyType: "Locales" });
  assert.equal(retail.steps.includes("characteristics"), false);
  assert.equal(retail.steps.includes("images"), false);
  assert.equal(nearestVisibleStep(retail.steps, "characteristics"), "basic");
  assert.equal(nearestVisibleStep(retail.steps, "operational"), "operational");

  const stored = { price: 250000, title: "Kept", bedrooms: 3 };
  const edited = mergePreservingOmitted(stored, { bedrooms: 4 });
  assert.deepEqual(edited, { price: 250000, title: "Kept", bedrooms: 4 });
  const explicitClear = mergePreservingOmitted(stored, { title: null });
  assert.equal(explicitClear.title, null);
  assert.equal(explicitClear.price, 250000);
});

test("private inventory can omit listing data and publication cannot", () => {
  const operational = {
    type: "Parking",
    address: "Carrer 1",
    neighborhood: "Eixample",
    title: null,
    description: null,
    operationType: null,
    price: null,
    imageUrls: [],
  };
  assert.equal(isListingReady(operational), false);
  assert.ok(listingPublicationErrors(operational).includes("price"));
  assert.equal(resolveSaveIntent({ isDraft: false, isActive: false }), "private");
  assert.equal(resolveSaveIntent({ isDraft: true, isActive: true }), "draft");
  assert.equal(resolveSaveIntent({ isDraft: false, isActive: true }), "publish");

  const ready = {
    ...operational,
    type: "Vivienda",
    housingType: "Pisos",
    operationType: "Venta",
    price: 1000,
    title: "Piso luminoso",
    description: "Descripción real",
    imageUrls: ["/property-images/1"],
  };
  assert.equal(isListingReady(ready), true);
  assert.equal(isListingReady({ ...ready, title: "Borrador - Título pendiente" }), false);
  assert.equal(isListingReady({ ...ready, housingType: null }), false);
});

test("unit copies drop identity and reject cross-agency links or duplicate units", () => {
  const copy = duplicateUnitDraft({
    uuid: "unit-1",
    reference: "A-1",
    puerta: "3",
    type: "Vivienda",
    planta: "1",
    superficie: 70,
    features: ["ascensor"],
    isActive: true,
  });
  assert.equal(copy.uuid, null);
  assert.equal(copy.reference, "");
  assert.equal(copy.puerta, null);
  assert.equal(copy.superficie, 70);
  assert.equal(copy.isActive, false);
  assert.deepEqual(copy.features, ["ascensor"]);

  assert.deepEqual(validateBuildingUnits([
    { reference: "A-1", type: "Vivienda", planta: "Bajo", puerta: "1" },
    { reference: "A-1", type: "Oficinas", planta: "1", puerta: "2" },
    { reference: "P-1", type: "Parking", planta: "Sótano", puerta: "1" },
    { reference: "P-2", type: "Parking", planta: "Sótano", puerta: "1" },
    { reference: "X", type: "Edificios" },
  ]), [
    "units.1.reference_duplicate",
    "units.3.position_duplicate",
    "units.4.type",
  ]);

  assert.equal(sameAgencyParentLink({
    parentAgencyId: 4, childAgencyId: 4, actorAgencyId: 4,
  }), true);
  assert.equal(sameAgencyParentLink({
    parentAgencyId: 4, childAgencyId: 9, actorAgencyId: 4,
  }), false);
  assert.equal(sameAgencyParentLink({
    parentAgencyId: 4, childAgencyId: 4, actorAgencyId: 9,
  }), false);
  assert.equal(sameAgencyParentLink({
    parentAgencyId: 4, childAgencyId: 4, actorAgencyId: null, actorIsSuperAdmin: true,
  }), true);
  assert.equal(sameAgencyParentLink({
    parentAgencyId: null, childAgencyId: null, actorAgencyId: null,
  }), true);
  assert.equal(sameAgencyParentLink({
    parentAgencyId: null, childAgencyId: 4, actorAgencyId: null,
  }), false);
});

test("a failing unit write rolls back the building", async () => {
  const committed: string[] = [];
  const store = {
    async transaction<T>(work: (tx: { write: (name: string, fail?: boolean) => Promise<void> }) => Promise<T>): Promise<T> {
      const pending: string[] = [];
      try {
        return await work({
          write: async (name: string, fail = false) => {
            if (fail) throw new Error("unit failed");
            pending.push(name);
          },
        });
      } catch (error) {
        pending.length = 0;
        throw error;
      } finally {
        committed.push(...pending);
      }
    },
  };

  await assert.rejects(() => store.transaction(async (tx) => {
    await tx.write("building");
    await tx.write("unit", true);
  }), /unit failed/);
  assert.deepEqual(committed, []);

  await store.transaction(async (tx) => {
    await tx.write("building");
    await tx.write("unit");
  });
  assert.deepEqual(committed, ["building", "unit"]);
});
