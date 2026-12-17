import { and, eq, isNull, or } from "drizzle-orm";
import { properties, type Property } from "@shared/schema";

// Historical listings without a moderation revision are grandfathered only if active and not drafts.
export const publicPropertyCondition = and(
  eq(properties.isActive, true),
  eq(properties.isDraft, false),
  or(isNull(properties.moderationRevision), eq(properties.moderationStatus, "approved")),
);

export function isPublicProperty(property: Pick<Property, "isActive" | "isDraft" | "moderationRevision" | "moderationStatus">) {
  return property.isActive && !property.isDraft &&
    (property.moderationRevision === null || property.moderationStatus === "approved");
}

const publicFields = [
  "uuid", "slug", "title", "description", "hideAddress", "neighborhood", "district", "city", "locality",
  "type", "operationType", "housingType", "housingStatus", "propertyCondition", "floor", "features",
  "availability", "availabilityDate", "price", "previousPrice", "bedrooms", "bathrooms", "superficie",
  "imageUrls", "mainImageIndex", "viewCount", "createdAt", "agentId", "agencyId", "isActive",
  "hasCedulaHabitabilidad",
] as const satisfies readonly (keyof Property)[];

export function publicPropertyDto(property: Partial<Property>) {
  const showAddress = property.hideAddress === false;
  return {
    ...Object.fromEntries(publicFields.map(field => [field, property[field]])),
    address: showAddress ? property.address : property.neighborhood,
    latitude: showAddress ? property.latitude : null,
    longitude: showAddress ? property.longitude : null,
  };
}
