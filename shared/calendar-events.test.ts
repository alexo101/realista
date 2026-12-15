import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PROPERTY_COMMUNICATION_FILTER,
  PROPERTY_COMMUNICATION_TYPES,
  TASK_EVENT_TYPE,
  eventTypesFromQueryValue,
  expandCalendarTypeFilter,
  taskScheduleError,
} from "./calendar-events";

describe("calendar type filter", () => {
  it("shows every event when nothing is selected", () => {
    assert.equal(expandCalendarTypeFilter([]), null);
    assert.equal(eventTypesFromQueryValue(undefined), null);
  });

  it("matches any selected manual type", () => {
    assert.deepEqual(expandCalendarTypeFilter(["Visita", TASK_EVENT_TYPE]), ["Visita", TASK_EVENT_TYPE]);
  });

  it("groups every property communication type under one option", () => {
    const types = expandCalendarTypeFilter([PROPERTY_COMMUNICATION_FILTER, "Llamada"]);
    assert.ok(types);
    assert.equal(types.includes("Llamada"), true);
    assert.equal(types.includes("Visita"), false);
    for (const type of PROPERTY_COMMUNICATION_TYPES) {
      assert.equal(types.includes(type), true);
    }
    assert.equal(PROPERTY_COMMUNICATION_TYPES.length, 13);
  });

  it("ignores unknown options and parses repeated or comma-separated query values", () => {
    assert.equal(expandCalendarTypeFilter(["unknown"]), null);
    assert.deepEqual(
      eventTypesFromQueryValue(["Visita,Tarea", "property_communications"]),
      ["Visita", "Tarea", ...PROPERTY_COMMUNICATION_TYPES],
    );
  });
});

describe("task schedule validation", () => {
  it("requires a real date and time only for tasks", () => {
    assert.equal(taskScheduleError({ eventType: "Visita" }), null);
    assert.match(taskScheduleError({ eventType: TASK_EVENT_TYPE }) ?? "", /valid date/);
    assert.match(taskScheduleError({
      eventType: TASK_EVENT_TYPE,
      eventDate: "2026-02-31",
      eventTime: "09:00",
    }) ?? "", /valid date/);
    assert.match(taskScheduleError({
      eventType: TASK_EVENT_TYPE,
      eventDate: "2026-12-15",
      eventTime: "24:00",
    }) ?? "", /valid date/);
    assert.equal(taskScheduleError({
      eventType: TASK_EVENT_TYPE,
      eventDate: "2024-02-29",
      eventTime: "9:05",
    }), null);
  });

  it("checks the resulting schedule on partial updates and allows link-only edits", () => {
    const existing = { eventType: TASK_EVENT_TYPE, eventDate: "2026-12-15", eventTime: "09:00" };
    assert.equal(taskScheduleError({ existing, eventDate: undefined, eventTime: undefined }), null);
    assert.match(taskScheduleError({ existing, eventDate: "" }) ?? "", /valid date/);
    assert.equal(taskScheduleError({
      existing: { eventType: "Llamada", eventDate: "2026-12-15", eventTime: "09:00" },
      eventType: TASK_EVENT_TYPE,
    }), null);
    assert.equal(taskScheduleError({ existing, eventType: "Llamada", eventDate: "" }), null);
  });
});
