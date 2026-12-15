import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compareTasks,
  isTaskOverdue,
  matchesTaskQuickFilter,
  nextCompletedAt,
  normalizeTaskWrite,
  taskPatchSchema,
  taskWriteSchema,
} from "./tasks";

const atMadrid = (iso: string) => new Date(`${iso}:00+01:00`);

describe("task validation", () => {
  it("requires a name, real date and time, and defaults status", () => {
    assert.equal(taskWriteSchema.safeParse({ name: "  ", dueDate: "2026-12-15", dueTime: "09:00" }).success, false);
    assert.equal(taskWriteSchema.safeParse({ name: "Call back", dueDate: "2026-02-31", dueTime: "09:00" }).success, false);
    assert.equal(taskWriteSchema.safeParse({ name: "Call back", dueDate: "2026-12-15", dueTime: "24:00" }).success, false);
    const parsed = taskWriteSchema.parse({ name: " Call back ", dueDate: "2026-12-15", dueTime: "9:05" });
    assert.deepEqual(normalizeTaskWrite(parsed), {
      name: "Call back",
      notes: null,
      dueDate: "2026-12-15",
      dueTime: "09:05",
      status: "todo",
      priority: null,
      clientId: null,
      propertyUuid: null,
    });
  });

  it("accepts optional notes, links and priority, and rejects an empty update", () => {
    const parsed = taskWriteSchema.parse({
      name: "Send proposal",
      notes: " Include the terrace ",
      dueDate: "2024-02-29",
      dueTime: "18:30",
      priority: "high",
      clientId: 4,
      propertyUuid: "550e8400-e29b-41d4-a716-446655440000",
    });
    assert.equal(normalizeTaskWrite(parsed).notes, "Include the terrace");
    assert.equal(taskPatchSchema.safeParse({}).success, false);
    assert.equal(taskPatchSchema.safeParse({ priority: null }).success, true);
  });
});

describe("task lifecycle", () => {
  const active = { dueDate: "2026-12-15", dueTime: "09:00", status: "todo" };

  it("marks a task overdue only after its deadline minute", () => {
    assert.equal(isTaskOverdue(active, atMadrid("2026-12-15T08:59")), false);
    assert.equal(isTaskOverdue(active, atMadrid("2026-12-15T09:00")), false);
    assert.equal(isTaskOverdue(active, atMadrid("2026-12-15T09:01")), true);
    assert.equal(isTaskOverdue({ ...active, status: "completed" }, atMadrid("2026-12-16T09:01")), false);
  });

  it("keeps the quick filters distinct", () => {
    const now = atMadrid("2026-12-15T12:00");
    const earlier = { dueDate: "2026-12-15", dueTime: "09:00", status: "todo" };
    const laterToday = { dueDate: "2026-12-15", dueTime: "18:00", status: "in_progress" };
    const tomorrow = { dueDate: "2026-12-16", dueTime: "09:00", status: "todo" };
    const done = { dueDate: "2026-12-14", dueTime: "09:00", status: "completed" };
    assert.equal(matchesTaskQuickFilter(earlier, "overdue", now), true);
    assert.equal(matchesTaskQuickFilter(earlier, "today", now), true);
    assert.equal(matchesTaskQuickFilter(laterToday, "today", now), true);
    assert.equal(matchesTaskQuickFilter(laterToday, "upcoming", now), false);
    assert.equal(matchesTaskQuickFilter(tomorrow, "upcoming", now), true);
    assert.equal(matchesTaskQuickFilter(done, "completed", now), true);
    assert.equal(matchesTaskQuickFilter(done, "overdue", now), false);
  });

  it("sets the completion timestamp once and clears it when reopened", () => {
    const first = new Date("2026-12-15T10:00:00Z");
    const second = new Date("2026-12-16T10:00:00Z");
    const completed = nextCompletedAt({ status: "todo", completedAt: null }, "completed", first);
    assert.equal(completed, first);
    assert.equal(nextCompletedAt({ status: "completed", completedAt: first }, "completed", second), first);
    assert.equal(nextCompletedAt({ status: "completed", completedAt: first }, "in_progress", second), null);
  });

  it("surfaces overdue work before the nearest outstanding deadline", () => {
    const now = atMadrid("2026-12-15T12:00");
    const tasks = [
      { name: "done", dueDate: "2026-12-14", dueTime: "09:00", status: "completed", priority: "high" },
      { name: "later", dueDate: "2026-12-16", dueTime: "09:00", status: "todo", priority: "low" },
      { name: "soon", dueDate: "2026-12-15", dueTime: "18:00", status: "todo", priority: null },
      { name: "late", dueDate: "2026-12-14", dueTime: "09:00", status: "in_progress", priority: "medium" },
    ];
    const names = [...tasks].sort((a, b) => compareTasks(a, b, "workload", now)).map((task) => task.name);
    assert.deepEqual(names, ["late", "soon", "later", "done"]);
  });
});
