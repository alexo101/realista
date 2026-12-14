import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { agencies, type AgencyBusinessType } from "@shared/schema";
import {
  defaultFormMode,
  isAgencyBusinessType,
  isListingReady,
  listingPublicationErrors,
  mergePreservingOmitted,
  resolveSaveIntent,
  type FormMode,
  type SaveIntent,
} from "@shared/property-form-rules";

export class PropertyAccessError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type PropertyFormContext = {
  agencyId: number | null;
  businessType: AgencyBusinessType | null;
  defaultMode: FormMode;
};

const OWNERSHIP_KEYS = ["agentId", "agencyId", "clientId", "businessType", "parentPropertyUuid"] as const;

export async function businessTypeForAgency(agencyId: number | null | undefined): Promise<AgencyBusinessType | null> {
  if (!agencyId) return null;
  const [agency] = await db
    .select({ businessType: agencies.businessType })
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  return isAgencyBusinessType(agency?.businessType) ? agency.businessType : null;
}

export async function resolveCreationContext(user: Express.Request["user"]): Promise<PropertyFormContext> {
  if (!user || user.isClient) {
    throw new PropertyAccessError(403, "Acceso restringido a agentes");
  }
  if (user.agentType === "super_admin") {
    const businessType = await businessTypeForAgency(user.agencyId);
    return { agencyId: user.agencyId ?? null, businessType, defaultMode: defaultFormMode(businessType) };
  }
  const role = await storage.getAgentRole(user.id);
  if (user.agencyId && role.agencyId !== user.agencyId) {
    throw new PropertyAccessError(403, "No puedes crear inmuebles para otra agencia");
  }
  const agencyId = role.agencyId ?? null;
  const businessType = await businessTypeForAgency(agencyId);
  return { agencyId, businessType, defaultMode: defaultFormMode(businessType) };
}

export async function formContextForProperty(property: { agencyId?: number | null }): Promise<PropertyFormContext> {
  const businessType = await businessTypeForAgency(property.agencyId);
  return {
    agencyId: property.agencyId ?? null,
    businessType,
    defaultMode: defaultFormMode(businessType),
  };
}

export function rejectOwnershipOverride(body: Record<string, unknown>, expected: {
  agentId?: number | null;
  agencyId?: number | null;
  clientId?: number | null;
  parentPropertyUuid?: string | null;
}) {
  if ("businessType" in body) {
    throw new PropertyAccessError(400, "El tipo de actividad de la agencia no se modifica desde el inmueble");
  }
  if ("agencyId" in body && body.agencyId != null && Number(body.agencyId) !== (expected.agencyId ?? null)) {
    throw new PropertyAccessError(403, "No puedes cambiar la agencia del inmueble");
  }
  if ("agentId" in body && body.agentId != null && Number(body.agentId) !== (expected.agentId ?? null)) {
    throw new PropertyAccessError(403, "No puedes cambiar el agente del inmueble");
  }
  if ("clientId" in body && body.clientId != null && Number(body.clientId) !== (expected.clientId ?? null)) {
    throw new PropertyAccessError(403, "No puedes cambiar el propietario del inmueble");
  }
  if ("parentPropertyUuid" in body && (body.parentPropertyUuid ?? null) !== (expected.parentPropertyUuid ?? null)) {
    throw new PropertyAccessError(403, "No puedes cambiar el edificio al que pertenece el inmueble");
  }
}

export function stripOwnershipKeys(body: Record<string, unknown>): Record<string, unknown> {
  const data = { ...body };
  for (const key of OWNERSHIP_KEYS) delete data[key];
  return data;
}

export function normalizeListingEmpties(body: Record<string, unknown>): Record<string, unknown> {
  const data = { ...body };
  for (const key of ["title", "description", "operationType", "additionalInformation"] as const) {
    if (data[key] === "") data[key] = null;
  }
  if (data.price === "" || data.price === undefined) {
    if ("price" in body && (body.price === "" || body.price === null)) data.price = null;
  } else if (data.price != null && data.price !== "") {
    const price = Number(data.price);
    data.price = Number.isFinite(price) ? price : null;
  }
  if (data.numberOfFloors === "" || data.numberOfFloors === null) data.numberOfFloors = null;
  else if (data.numberOfFloors != null) data.numberOfFloors = Number(data.numberOfFloors);
  return data;
}

export function prepareInventoryWrite(input: Record<string, unknown>, current?: Record<string, unknown>) {
  const normalized = normalizeListingEmpties(stripOwnershipKeys(input));
  const merged = mergePreservingOmitted(current ?? {}, normalized);
  const intent: SaveIntent = resolveSaveIntent({
    isDraft: normalized.isDraft as boolean | null | undefined,
    isActive: normalized.isActive as boolean | null | undefined,
  }, current as { isDraft?: boolean | null; isActive?: boolean | null; moderationRequestedActive?: boolean | null } | undefined);

  if (intent === "publish" && !isListingReady(merged as any)) {
    throw new PropertyAccessError(400, `Faltan datos del anuncio: ${listingPublicationErrors(merged as any).join(", ")}`);
  }
  return { normalized, merged, intent };
}

export function moderationFieldsForIntent(intent: SaveIntent, requestedActive: boolean) {
  if (intent === "publish") {
    return {
      isDraft: false,
      isActive: false,
      moderationRevision: randomUUID(),
      moderationScanStartedAt: new Date(),
      moderationRequestedActive: requestedActive,
      moderationStatus: "scanning",
      moderationReason: null,
      moderationFlaggedItems: [],
      moderatedBy: null,
      moderatedAt: null,
    };
  }
  if (intent === "draft") {
    return {
      isDraft: true,
      isActive: false,
      moderationRevision: randomUUID(),
      moderationScanStartedAt: null,
      moderationRequestedActive: false,
      moderationStatus: "draft",
      moderationReason: null,
      moderationFlaggedItems: [],
      moderatedBy: null,
      moderatedAt: null,
    };
  }
  return {
    isDraft: false,
    isActive: false,
    moderationRevision: randomUUID(),
    moderationScanStartedAt: null,
    moderationRequestedActive: false,
    moderationStatus: "private",
    moderationReason: null,
    moderationFlaggedItems: [],
    moderatedBy: null,
    moderatedAt: null,
  };
}
