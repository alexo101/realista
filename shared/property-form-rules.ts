import { AGENCY_BUSINESS_TYPES, type AgencyBusinessType } from "./schema";

/** Spanish property-type keys already stored on listings. */
export const PROPERTY_TYPES = [
  "Vivienda",
  "Oficinas",
  "Locales",
  "Parking",
  "Terrenos",
  "Trasteros",
  "Edificios",
] as const;

export type PropertyTypeCode = (typeof PROPERTY_TYPES)[number];

export const UNIT_PROPERTY_TYPES = [
  "Vivienda",
  "Oficinas",
  "Locales",
  "Parking",
  "Trasteros",
] as const;

export type UnitPropertyType = (typeof UNIT_PROPERTY_TYPES)[number];

export const FLOOR_LEVELS = [
  "Sótano 2",
  "Sótano",
  "Bajo",
  "1", "2", "3", "4", "5", "6", "7", "8", "9", "10",
  "11", "12", "13", "14", "15", "16", "17", "18", "19", "20",
] as const;

export const SIMPLIFIED_BUSINESS_TYPES = [
  "property_developer_and_building_contractor",
  "social_landlord",
] as const satisfies readonly AgencyBusinessType[];

/** Shorter labels a future importer may receive. Stored records keep the long keys. */
const BUSINESS_TYPE_ALIASES: Record<string, AgencyBusinessType> = {
  real_estate_agency_management: "real_estate_agency_and_management",
  real_estate_agency_and_management: "real_estate_agency_and_management",
  property_developer_building_contractor: "property_developer_and_building_contractor",
  property_developer_and_building_contractor: "property_developer_and_building_contractor",
  social_landlord: "social_landlord",
};

export type FormMode = "full" | "simplified";

export type FormStepId =
  | "basic"
  | "location"
  | "characteristics"
  | "operational"
  | "features"
  | "images"
  | "description";

export type FormFieldId =
  | "reference"
  | "type"
  | "housingType"
  | "planta"
  | "puerta"
  | "superficie"
  | "bedrooms"
  | "bathrooms"
  | "numberOfFloors"
  | "location"
  | "amenities"
  | "additionalFeatures"
  | "specialFeatures"
  | "officeFeatures"
  | "landCharacteristics"
  | "availability"
  | "propertyCondition"
  | "housingStatus"
  | "additionalInformation"
  | "documents"
  | "operationType"
  | "price"
  | "isActive"
  | "title"
  | "description"
  | "images";

export const FEATURE_GROUPS = {
  amenities: ["aire-acondicionado", "calefaccion", "ascensor", "terraza", "balcon", "jardin", "piscina", "armarios-empotrados"],
  additionalFeatures: ["trastero", "garaje", "parking", "bien-conectado", "exterior", "amueblado", "electrodomesticos", "bano-suite"],
  specialFeatures: ["accesible", "permite-mascota", "vistas-mar", "security", "gym", "fireplace"],
  officeFeatures: ["ascensor", "calefaccion", "aire-acondicionado", "parking"],
  landCharacteristics: ["urbanizable", "rustico", "edificable", "acceso-rodado", "vallado"],
} as const;

const LISTING_FIELDS: FormFieldId[] = ["operationType", "price", "isActive", "title", "description", "images"];

const OPERATIONAL_BY_TYPE: Record<PropertyTypeCode, FormFieldId[]> = {
  Vivienda: [
    "reference", "type", "housingType", "planta", "superficie", "bedrooms", "bathrooms", "location",
    "amenities", "additionalFeatures", "specialFeatures",
    "availability", "propertyCondition", "housingStatus",
  ],
  Oficinas: [
    "reference", "type", "superficie", "planta", "bathrooms", "location",
    "officeFeatures", "propertyCondition", "availability",
  ],
  Locales: [
    "reference", "type", "superficie", "planta", "location",
    "propertyCondition", "availability",
  ],
  Parking: [
    "reference", "type", "planta", "puerta", "superficie", "location",
    "availability", "propertyCondition", "additionalInformation",
  ],
  Terrenos: [
    "reference", "type", "superficie", "location",
    "availability", "landCharacteristics", "propertyCondition", "documents", "additionalInformation",
  ],
  Trasteros: [
    "reference", "type", "planta", "puerta", "superficie", "location",
    "availability", "propertyCondition", "additionalInformation",
  ],
  Edificios: [
    "reference", "type", "location", "numberOfFloors", "additionalInformation", "documents",
    "amenities", "additionalFeatures", "specialFeatures",
  ],
};

const STEP_FIELDS: Record<FormStepId, FormFieldId[]> = {
  basic: ["reference", "type", "housingType", "planta", "puerta", "superficie", "bedrooms", "bathrooms", "numberOfFloors", "operationType", "price"],
  location: ["location"],
  characteristics: ["amenities", "additionalFeatures", "specialFeatures", "officeFeatures", "landCharacteristics"],
  operational: ["availability", "propertyCondition", "housingStatus", "additionalInformation", "documents"],
  features: [
    "amenities", "additionalFeatures", "specialFeatures", "officeFeatures", "landCharacteristics",
    "availability", "propertyCondition", "housingStatus", "additionalInformation", "documents", "isActive",
  ],
  images: ["images"],
  description: ["title", "description"],
};

const FULL_STEP_ORDER: FormStepId[] = ["basic", "location", "features", "images", "description"];
const SIMPLIFIED_STEP_ORDER: FormStepId[] = ["basic", "location", "characteristics", "operational"];

export type FormPresentation = {
  businessType: AgencyBusinessType | null;
  mode: FormMode;
  canExpand: boolean;
  propertyType: PropertyTypeCode | null;
  fields: FormFieldId[];
  steps: FormStepId[];
  listingFields: FormFieldId[];
};

export function normalizeImportedBusinessType(value: unknown): AgencyBusinessType | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return BUSINESS_TYPE_ALIASES[value.trim()] ?? null;
}

export function isAgencyBusinessType(value: unknown): value is AgencyBusinessType {
  return typeof value === "string" && (AGENCY_BUSINESS_TYPES as readonly string[]).includes(value);
}

export function defaultFormMode(businessType: AgencyBusinessType | null | undefined): FormMode {
  if (!businessType) return "full";
  return (SIMPLIFIED_BUSINESS_TYPES as readonly string[]).includes(businessType) ? "simplified" : "full";
}

export function isPropertyTypeCode(value: unknown): value is PropertyTypeCode {
  return typeof value === "string" && (PROPERTY_TYPES as readonly string[]).includes(value);
}

export function isUnitPropertyType(value: unknown): value is UnitPropertyType {
  return typeof value === "string" && (UNIT_PROPERTY_TYPES as readonly string[]).includes(value);
}

function fieldsFor(propertyType: PropertyTypeCode | null, mode: FormMode): FormFieldId[] {
  if (!propertyType) {
    const base: FormFieldId[] = ["reference", "type", "location"];
    return mode === "full" ? [...base, ...LISTING_FIELDS] : base;
  }
  const operational = OPERATIONAL_BY_TYPE[propertyType];
  if (mode === "simplified") return [...operational];
  const listing = propertyType === "Edificios"
    ? LISTING_FIELDS
    : LISTING_FIELDS;
  return Array.from(new Set([...operational, ...listing]));
}

export function resolveFormPresentation(input: {
  businessType?: AgencyBusinessType | null;
  propertyType?: string | null;
  showAllDetails?: boolean;
}): FormPresentation {
  const businessType = input.businessType ?? null;
  const canExpand = defaultFormMode(businessType) === "simplified";
  const mode: FormMode = canExpand && input.showAllDetails ? "full" : defaultFormMode(businessType);
  const propertyType = isPropertyTypeCode(input.propertyType) ? input.propertyType : null;
  const fields = fieldsFor(propertyType, mode);
  const fieldSet = new Set(fields);
  const order = mode === "full" ? FULL_STEP_ORDER : SIMPLIFIED_STEP_ORDER;
  const steps = order.filter((step) => STEP_FIELDS[step].some((field) => fieldSet.has(field)));
  return {
    businessType,
    mode,
    canExpand,
    propertyType,
    fields,
    steps,
    listingFields: LISTING_FIELDS.filter((field) => fieldSet.has(field)),
  };
}

export function fieldVisible(presentation: FormPresentation, field: FormFieldId): boolean {
  return presentation.fields.includes(field);
}

export function nearestVisibleStep(steps: FormStepId[], current: FormStepId | null): FormStepId {
  if (current && steps.includes(current)) return current;
  return steps[0] ?? "basic";
}

const DRAFT_TITLE = "Borrador - Título pendiente";
const DRAFT_DESCRIPTION = "Borrador - Información pendiente";

export type ListingRecord = {
  type?: string | null;
  title?: string | null;
  description?: string | null;
  operationType?: string | null;
  price?: number | null;
  imageUrls?: string[] | null;
  housingType?: string | null;
  address?: string | null;
  neighborhood?: string | null;
};

/** Fields required before a record may become public or enter content screening. */
export function listingPublicationErrors(record: ListingRecord): string[] {
  const errors: string[] = [];
  if (!record.address?.trim()) errors.push("address");
  if (!record.neighborhood?.trim()) errors.push("neighborhood");
  if (!record.type) errors.push("type");
  if (record.type === "Vivienda" && !record.housingType) errors.push("housingType");
  if (record.operationType !== "Venta" && record.operationType !== "Alquiler") errors.push("operationType");
  if (record.price == null || !Number.isFinite(record.price) || record.price < 1) errors.push("price");
  if (!record.title?.trim() || record.title.includes(DRAFT_TITLE)) errors.push("title");
  if (!record.description?.trim() || record.description.includes(DRAFT_DESCRIPTION)) errors.push("description");
  if (!record.imageUrls || record.imageUrls.length === 0) errors.push("images");
  return errors;
}

export function isListingReady(record: ListingRecord): boolean {
  return listingPublicationErrors(record).length === 0;
}

export type SaveIntent = "draft" | "private" | "publish";

export function resolveSaveIntent(input: {
  isDraft?: boolean | null;
  isActive?: boolean | null;
}, current?: { isDraft?: boolean | null; isActive?: boolean | null; moderationRequestedActive?: boolean | null }): SaveIntent {
  const isDraft = input.isDraft ?? current?.isDraft ?? true;
  const requestedActive = input.isActive ?? current?.moderationRequestedActive ?? current?.isActive ?? false;
  if (isDraft) return "draft";
  if (requestedActive) return "publish";
  return "private";
}

/** Keep stored values when a payload omits them. Explicit nulls are kept as explicit edits. */
export function mergePreservingOmitted<T extends Record<string, unknown>>(current: T, incoming: Record<string, unknown>): T {
  const merged = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value !== undefined) {
      (merged as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

export type BuildingUnitDraft = {
  uuid?: string | null;
  reference?: string | null;
  type?: string | null;
  planta?: string | null;
  puerta?: string | null;
  superficie?: number | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  housingType?: string | null;
  features?: string[] | null;
  availability?: string | null;
  propertyCondition?: string | null;
  housingStatus?: string | null;
  additionalInformation?: string | null;
  isDraft?: boolean | null;
  isActive?: boolean | null;
  managementStatus?: string | null;
};

export function duplicateUnitDraft(unit: BuildingUnitDraft): BuildingUnitDraft {
  return {
    type: unit.type,
    planta: unit.planta,
    superficie: unit.superficie,
    bedrooms: unit.bedrooms,
    bathrooms: unit.bathrooms,
    housingType: unit.housingType,
    features: unit.features ? [...unit.features] : [],
    availability: unit.availability,
    propertyCondition: unit.propertyCondition,
    housingStatus: unit.housingStatus,
    additionalInformation: unit.additionalInformation,
    reference: "",
    puerta: null,
    uuid: null,
    isDraft: true,
    isActive: false,
  };
}

export function validateBuildingUnits(units: BuildingUnitDraft[]): string[] {
  const errors: string[] = [];
  const references = new Set<string>();
  const positions = new Set<string>();
  units.forEach((unit, index) => {
    const label = `units.${index}`;
    if (!isUnitPropertyType(unit.type)) errors.push(`${label}.type`);
    const reference = unit.reference?.trim() ?? "";
    if (!reference) errors.push(`${label}.reference`);
    else if (references.has(reference.toLowerCase())) errors.push(`${label}.reference_duplicate`);
    else references.add(reference.toLowerCase());
    if (unit.planta && unit.puerta) {
      const position = `${unit.planta}::${unit.puerta.trim().toLowerCase()}`;
      if (positions.has(position)) errors.push(`${label}.position_duplicate`);
      else positions.add(position);
    }
  });
  return errors;
}

export function sameAgencyParentLink(input: {
  parentAgencyId: number | null;
  childAgencyId: number | null;
  actorAgencyId: number | null;
  actorIsSuperAdmin?: boolean;
}): boolean {
  if (input.parentAgencyId !== input.childAgencyId) return false;
  if (input.actorIsSuperAdmin) return true;
  if (input.parentAgencyId == null) return input.actorAgencyId == null;
  return input.actorAgencyId === input.parentAgencyId;
}
