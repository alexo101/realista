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
    ...(!showAddress && property.uuid && property.latitude != null && property.longitude != null &&
      Number.isFinite(property.latitude) && Number.isFinite(property.longitude) ? {
        approximateLocation: approximatePropertyLocation(property.uuid, property.latitude, property.longitude),
      } : {}),
  };
}

export function publicPropertyListDto(property: Partial<Property>) {
  const { uuid, slug, title, neighborhood, district, city, type, operationType, housingType,
    propertyCondition, availability, floor, features, price, previousPrice, bedrooms, bathrooms,
    superficie, imageUrls, mainImageIndex, createdAt, agentId, agencyId } = property;
  return { uuid, slug, title, neighborhood, district, city, type, operationType, housingType,
    propertyCondition, availability, floor, features, price, previousPrice, bedrooms, bathrooms,
    superficie, imageUrls, mainImageIndex, createdAt, agentId, agencyId,
    address: property.hideAddress === false ? property.address : neighborhood,
  };
}

function approximatePropertyLocation(uuid: string, latitude: number, longitude: number) {
  const seed = uuid.split("").reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619), 2166136261) >>> 0;
  const cell = 0.01;
  const approximate = (coordinate: number, fraction: number) =>
    Math.round(coordinate / cell) * cell + (fraction / 0xffff - 0.5) * cell * 0.6;
  return { lat: approximate(latitude, seed & 0xffff), lng: approximate(longitude, seed >>> 16) };
}
