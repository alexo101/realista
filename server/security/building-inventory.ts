import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { properties, type Property } from "@shared/schema";
import {
  isUnitPropertyType,
  sameAgencyParentLink,
  validateBuildingUnits,
  type BuildingUnitDraft,
} from "@shared/property-form-rules";
import { PropertyAccessError } from "./property-inventory";

type BuildingFields = {
  reference?: string | null;
  address: string;
  locality?: string | null;
  streetName?: string | null;
  streetNumber?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  hideAddress?: boolean | null;
  neighborhood: string;
  city?: string | null;
  district?: string | null;
  numberOfFloors?: number | null;
  additionalInformation?: string | null;
  features?: string[] | null;
  availability?: string | null;
  propertyCondition?: string | null;
};

type UnitWrite = BuildingUnitDraft & {
  address: string;
  neighborhood: string;
  city?: string | null;
  district?: string | null;
  locality?: string | null;
  streetName?: string | null;
  streetNumber?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  hideAddress?: boolean | null;
  agencyId: number | null;
  agentId: number | null;
};

export type BuildingSaveInput = {
  buildingUuid?: string | null;
  building: BuildingFields;
  units: BuildingUnitDraft[];
  agentId: number;
  agencyId: number | null;
  actorIsSuperAdmin?: boolean;
};

function privateRecordDefaults() {
  return {
    isDraft: false,
    isActive: false,
    moderationRevision: randomUUID(),
    moderationScanStartedAt: null,
    moderationRequestedActive: false,
    moderationStatus: "private" as const,
    moderationReason: null,
    moderationFlaggedItems: [] as string[],
    moderatedBy: null,
    moderatedAt: null,
    title: null,
    description: null,
    operationType: null,
    price: null,
  };
}

function unitStatus(unit: BuildingUnitDraft, existing?: Property | null) {
  if (unit.isDraft == null && unit.isActive == null && existing) {
    return {
      isDraft: existing.isDraft,
      isActive: existing.isActive,
      moderationStatus: existing.moderationStatus,
      moderationRequestedActive: existing.moderationRequestedActive,
      moderationRevision: existing.moderationRevision,
    };
  }
  const isDraft = unit.isDraft ?? false;
  const isActive = unit.isActive ?? false;
  if (!isDraft && isActive) {
    throw new PropertyAccessError(400, "Una unidad se publica desde su propio anuncio, no al guardar el edificio");
  }
  return {
    ...privateRecordDefaults(),
    isDraft,
    isActive: false,
    moderationStatus: isDraft ? "draft" as const : "private" as const,
  };
}

export async function saveBuildingWithUnits(input: BuildingSaveInput): Promise<{ building: Property; units: Property[] }> {
  const unitErrors = validateBuildingUnits(input.units);
  if (unitErrors.length > 0) {
    throw new PropertyAccessError(400, `Unidades no válidas: ${unitErrors.join(", ")}`);
  }
  if (!input.building.address?.trim() || !input.building.neighborhood?.trim()) {
    throw new PropertyAccessError(400, "El edificio necesita dirección y barrio");
  }

  return db.transaction(async (tx) => {
    let building: Property | undefined;
    if (input.buildingUuid) {
      const [current] = await tx.select().from(properties).where(eq(properties.uuid, input.buildingUuid)).limit(1);
      if (!current) throw new PropertyAccessError(404, "Edificio no encontrado");
      if (current.type !== "Edificios") throw new PropertyAccessError(400, "El inmueble no es un edificio");
      const allowed = input.actorIsSuperAdmin
        || (current.agencyId != null && current.agencyId === input.agencyId)
        || (current.agencyId == null && input.agencyId == null && current.agentId === input.agentId);
      if (!allowed) throw new PropertyAccessError(403, "No puedes modificar un edificio de otra agencia");
      const [updated] = await tx.update(properties).set({
        reference: input.building.reference ?? current.reference,
        address: input.building.address,
        locality: input.building.locality ?? current.locality,
        streetName: input.building.streetName ?? current.streetName,
        streetNumber: input.building.streetNumber ?? current.streetNumber,
        latitude: input.building.latitude ?? current.latitude,
        longitude: input.building.longitude ?? current.longitude,
        hideAddress: input.building.hideAddress ?? current.hideAddress,
        neighborhood: input.building.neighborhood,
        city: input.building.city ?? current.city,
        district: input.building.district ?? current.district,
        numberOfFloors: input.building.numberOfFloors ?? current.numberOfFloors,
        additionalInformation: input.building.additionalInformation ?? current.additionalInformation,
        features: input.building.features ?? current.features,
        availability: input.building.availability ?? current.availability,
        propertyCondition: input.building.propertyCondition ?? current.propertyCondition,
        type: "Edificios",
      }).where(eq(properties.uuid, current.uuid)).returning();
      building = updated;
    } else {
      const [created] = await tx.insert(properties).values({
        ...privateRecordDefaults(),
        type: "Edificios",
        reference: input.building.reference ?? null,
        address: input.building.address,
        locality: input.building.locality ?? null,
        streetName: input.building.streetName ?? null,
        streetNumber: input.building.streetNumber ?? null,
        latitude: input.building.latitude ?? null,
        longitude: input.building.longitude ?? null,
        hideAddress: input.building.hideAddress ?? true,
        neighborhood: input.building.neighborhood,
        city: input.building.city ?? null,
        district: input.building.district ?? null,
        numberOfFloors: input.building.numberOfFloors ?? null,
        additionalInformation: input.building.additionalInformation ?? null,
        features: input.building.features ?? [],
        availability: input.building.availability ?? null,
        propertyCondition: input.building.propertyCondition ?? null,
        agentId: input.agentId,
        agencyId: input.agencyId,
        clientId: null,
      }).returning();
      building = created;
    }
    if (!building) throw new PropertyAccessError(500, "No se pudo guardar el edificio");

    const existingUnits = await tx.select().from(properties).where(eq(properties.parentPropertyUuid, building.uuid));
    const existingByUuid = new Map(existingUnits.map((unit) => [unit.uuid, unit]));
    const existingByReference = new Map(
      existingUnits.filter((unit) => unit.reference).map((unit) => [unit.reference!.trim().toLowerCase(), unit]),
    );
    const saved: Property[] = [];

    for (const unit of input.units) {
      if (!isUnitPropertyType(unit.type)) {
        throw new PropertyAccessError(400, "Tipo de unidad no permitido");
      }
      const matched = (unit.uuid && existingByUuid.get(unit.uuid))
        || existingByReference.get((unit.reference || "").trim().toLowerCase());
      if (unit.uuid && !matched) {
        throw new PropertyAccessError(403, "La unidad no pertenece a este edificio");
      }
      if (matched && matched.parentPropertyUuid !== building.uuid) {
        throw new PropertyAccessError(403, "No puedes vincular una unidad de otro edificio");
      }
      if (matched && !sameAgencyParentLink({
        parentAgencyId: building.agencyId,
        childAgencyId: matched.agencyId,
        actorAgencyId: input.agencyId,
        actorIsSuperAdmin: input.actorIsSuperAdmin,
      })) {
        throw new PropertyAccessError(403, "No puedes vincular una unidad de otra agencia");
      }
      const sharedLocation: UnitWrite = {
        ...unit,
        address: building.address,
        neighborhood: building.neighborhood,
        city: building.city,
        district: building.district,
        locality: building.locality,
        streetName: building.streetName,
        streetNumber: building.streetNumber,
        latitude: building.latitude,
        longitude: building.longitude,
        hideAddress: building.hideAddress,
        agencyId: building.agencyId,
        agentId: building.agentId,
      };
      if (matched) {
        const status = unitStatus(unit, matched);
        const [updated] = await tx.update(properties).set({
          reference: unit.reference ?? matched.reference,
          type: unit.type!,
          planta: unit.planta ?? matched.planta,
          puerta: unit.puerta ?? matched.puerta,
          superficie: unit.superficie ?? matched.superficie,
          bedrooms: unit.bedrooms ?? matched.bedrooms,
          bathrooms: unit.bathrooms ?? matched.bathrooms,
          housingType: unit.housingType ?? matched.housingType,
          features: unit.features ?? matched.features,
          availability: unit.availability ?? matched.availability,
          propertyCondition: unit.propertyCondition ?? matched.propertyCondition,
          housingStatus: unit.housingStatus ?? matched.housingStatus,
          additionalInformation: unit.additionalInformation ?? matched.additionalInformation,
          address: sharedLocation.address,
          neighborhood: sharedLocation.neighborhood,
          city: sharedLocation.city,
          district: sharedLocation.district,
          locality: sharedLocation.locality,
          streetName: sharedLocation.streetName,
          streetNumber: sharedLocation.streetNumber,
          latitude: sharedLocation.latitude,
          longitude: sharedLocation.longitude,
          ...status,
        }).where(and(eq(properties.uuid, matched.uuid), eq(properties.parentPropertyUuid, building.uuid))).returning();
        if (!updated) throw new PropertyAccessError(500, "No se pudo actualizar la unidad");
        saved.push(updated);
      } else {
        const status = unitStatus(unit, null);
        const [created] = await tx.insert(properties).values({
          ...status,
          type: unit.type!,
          reference: unit.reference ?? null,
          planta: unit.planta ?? null,
          puerta: unit.puerta ?? null,
          superficie: unit.superficie ?? null,
          bedrooms: unit.bedrooms ?? null,
          bathrooms: unit.bathrooms ?? null,
          housingType: unit.housingType ?? null,
          features: unit.features ?? [],
          availability: unit.availability ?? null,
          propertyCondition: unit.propertyCondition ?? null,
          housingStatus: unit.housingStatus ?? null,
          additionalInformation: unit.additionalInformation ?? null,
          address: sharedLocation.address,
          neighborhood: sharedLocation.neighborhood,
          city: sharedLocation.city,
          district: sharedLocation.district,
          locality: sharedLocation.locality,
          streetName: sharedLocation.streetName,
          streetNumber: sharedLocation.streetNumber,
          latitude: sharedLocation.latitude,
          longitude: sharedLocation.longitude,
          hideAddress: sharedLocation.hideAddress ?? true,
          parentPropertyUuid: building.uuid,
          agentId: building.agentId,
          agencyId: building.agencyId,
          clientId: null,
        }).returning();
        saved.push(created);
      }
    }

    const untouched = existingUnits.filter((unit) => !saved.some((savedUnit) => savedUnit.uuid === unit.uuid));
    return { building, units: [...saved, ...untouched] };
  });
}
