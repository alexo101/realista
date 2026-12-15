export const TASK_EVENT_TYPE = "Tarea";

export const MANUAL_EVENT_TYPES = ["Visita", "Llamada", "Seguimiento", TASK_EVENT_TYPE] as const;

export const PROPERTY_COMMUNICATION_FILTER = "property_communications";

export const PROPERTY_COMMUNICATION_TYPES = [
  "Actualización renta",
  "Desalojo",
  "Devolución de fianza",
  "Entrega de llave",
  "Finalización de contrato",
  "Incidencia en la propiedad",
  "Inclusión en fichero de morosos",
  "Inspección de propiedad",
  "Mantenimiento",
  "Obras",
  "Pago suministro",
  "Reparación",
  "Retraso de pago",
] as const;

export const CALENDAR_TYPE_FILTERS = [
  ...MANUAL_EVENT_TYPES,
  PROPERTY_COMMUNICATION_FILTER,
] as const;

export type CalendarTypeFilter = (typeof CALENDAR_TYPE_FILTERS)[number];

const EVENT_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const EVENT_TIME_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const CALENDAR_TYPE_FILTER_SET = new Set<string>(CALENDAR_TYPE_FILTERS);

export function isValidEventDate(value: string): boolean {
  const match = EVENT_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isValidEventTime(value: string): boolean {
  return EVENT_TIME_PATTERN.test(value);
}

/** Returns the stored event types to match, or null when every event should remain visible. */
export function expandCalendarTypeFilter(selected: readonly string[]): string[] | null {
  const picked = selected.filter((value) => CALENDAR_TYPE_FILTER_SET.has(value));
  if (picked.length === 0) return null;

  const types = new Set<string>();
  for (const value of picked) {
    if (value === PROPERTY_COMMUNICATION_FILTER) {
      for (const type of PROPERTY_COMMUNICATION_TYPES) types.add(type);
    } else {
      types.add(value);
    }
  }
  return Array.from(types);
}

export function eventTypesFromQueryValue(raw: unknown): string[] | null {
  const selected: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") {
      selected.push(...value.split(",").map((item) => item.trim()).filter(Boolean));
    } else if (Array.isArray(value)) {
      value.forEach(collect);
    }
  };
  collect(raw);
  return expandCalendarTypeFilter(selected);
}

type ExistingEventSchedule = {
  eventType: string;
  eventDate: string;
  eventTime: string;
};

/**
 * Tasks require a real date and time. Other event types keep their existing write rules.
 * Omitted fields on an update keep the stored schedule.
 */
export function taskScheduleError(input: {
  eventType?: unknown;
  eventDate?: unknown;
  eventTime?: unknown;
  existing?: ExistingEventSchedule | null;
}): string | null {
  const nextType = input.eventType !== undefined ? input.eventType : input.existing?.eventType;
  if (nextType !== TASK_EVENT_TYPE) return null;

  const date = input.eventDate !== undefined ? input.eventDate : input.existing?.eventDate;
  const time = input.eventTime !== undefined ? input.eventTime : input.existing?.eventTime;
  if (typeof date !== "string" || !isValidEventDate(date) || typeof time !== "string" || !isValidEventTime(time)) {
    return "A task requires a valid date (YYYY-MM-DD) and time (HH:MM)";
  }
  return null;
}
