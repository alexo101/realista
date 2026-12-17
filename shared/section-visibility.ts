import { z } from "zod";

/**
 * Dashboard sections (and sub-features) whose visibility a Super Admin can
 * switch off per agency and per agent. A missing key means ON.
 */
export const SECTION_KEYS = [
  "calendar",
  "tasks",
  "clients",
  "clientSharing",
  "messages",
  "propertyManager",
  "services",
  "reviews",
  "workdayControl",
  "absenceControl",
] as const;

export type SectionKey = (typeof SECTION_KEYS)[number];

export type SectionVisibility = Record<SectionKey, boolean>;

export type StoredSectionVisibility = Partial<SectionVisibility>;

export const DEFAULT_SECTION_VISIBILITY: SectionVisibility = Object.fromEntries(
  SECTION_KEYS.map((key) => [key, true]),
) as SectionVisibility;

/** Dashboard route slugs (`/gestionar/:agentUuid/:section`) gated by a key. */
export const SECTION_ROUTE_MAP: Record<string, SectionKey> = {
  calendario: "calendar",
  tareas: "tasks",
  clientes: "clients",
  mensajes: "messages",
  servicios: "services",
  resenas: "reviews",
  "control-jornada": "workdayControl",
  "control-ausencias": "absenceControl",
};

/** Preferred landing sections, in order; `perfil-agente` is never gated. */
const LANDING_ORDER = [
  "calendario",
  "tareas",
  "clientes",
  "mensajes",
  "propiedades",
  "servicios",
  "perfil-agente",
] as const;

export const sectionKeySchema = z.enum(SECTION_KEYS);

/** Body accepted by the Super Admin PATCH endpoints: any subset of keys. */
export const sectionVisibilityPatchSchema = z
  .partialRecord(sectionKeySchema, z.boolean())
  .refine((value) => Object.keys(value).length > 0, { message: "At least one key is required" });

/** Keeps only known keys with boolean values from whatever is stored. */
export function normalizeStoredSectionVisibility(raw: unknown): StoredSectionVisibility {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: StoredSectionVisibility = {};
  for (const key of SECTION_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") result[key] = value;
  }
  return result;
}

/** Fills missing keys with ON. */
export function withSectionDefaults(raw: unknown): SectionVisibility {
  return { ...DEFAULT_SECTION_VISIBILITY, ...normalizeStoredSectionVisibility(raw) };
}

/** A section is visible only if both the agency and the agent allow it. */
export function resolveSectionVisibility(agency: unknown, agent: unknown): SectionVisibility {
  const agencySettings = withSectionDefaults(agency);
  const agentSettings = withSectionDefaults(agent);
  return Object.fromEntries(
    SECTION_KEYS.map((key) => [key, agencySettings[key] && agentSettings[key]]),
  ) as SectionVisibility;
}

export function isSectionRouteVisible(section: string, visibility: SectionVisibility): boolean {
  const key = SECTION_ROUTE_MAP[section];
  return key ? visibility[key] : true;
}

export function firstVisibleSection(visibility: SectionVisibility): string {
  return LANDING_ORDER.find((section) => isSectionRouteVisible(section, visibility)) ?? "perfil-agente";
}
