import { z } from "zod";
import { isValidEventDate, isValidEventTime } from "./calendar-events";
import { getMadridNowKey } from "./event-status";

export const TASK_STATUSES = ["todo", "in_progress", "completed"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high"] as const;
export const TASK_QUICK_FILTERS = ["all", "today", "upcoming", "overdue", "completed"] as const;
export const TASK_SORTS = ["workload", "deadline", "priority", "status"] as const;

export const TASK_NAME_MAX = 200;
export const TASK_NOTES_MAX = 4000;

export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type TaskQuickFilter = (typeof TASK_QUICK_FILTERS)[number];
export type TaskSort = (typeof TASK_SORTS)[number];

export type TaskListQuery = {
  quick?: TaskQuickFilter;
  status?: TaskStatus;
  priority?: TaskPriority | "none";
  dueFrom?: string;
  dueTo?: string;
  clientId?: number;
  propertyUuid?: string;
  sort?: TaskSort;
  page?: number;
  limit?: number;
  now?: Date;
};

export type TaskSchedule = {
  dueDate: string;
  dueTime: string;
  status: string;
};

const STATUS_ORDER: Record<TaskStatus, number> = { todo: 0, in_progress: 1, completed: 2 };
const PRIORITY_ORDER: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 };

export function normalizeTaskTime(value: string): string | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match || !isValidEventTime(`${match[1]}:${match[2]}`)) return null;
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

export function taskDeadlineKey(task: Pick<TaskSchedule, "dueDate" | "dueTime">): string {
  return `${task.dueDate}T${task.dueTime}`;
}

/** Overdue is derived. A task is overdue only after its Madrid deadline minute and while it is not completed. */
export function isTaskOverdue(task: TaskSchedule, now: Date = new Date()): boolean {
  if (task.status === "completed") return false;
  const deadline = taskDeadlineKey(task);
  if (!isValidEventDate(task.dueDate) || !normalizeTaskTime(task.dueTime)) return false;
  return deadline < getMadridNowKey(now);
}

export function isTaskDueToday(task: Pick<TaskSchedule, "dueDate">, now: Date = new Date()): boolean {
  return task.dueDate === getMadridNowKey(now).slice(0, 10);
}

export function matchesTaskQuickFilter(task: TaskSchedule, filter: TaskQuickFilter, now: Date = new Date()): boolean {
  if (filter === "all") return true;
  if (filter === "completed") return task.status === "completed";
  if (task.status === "completed") return false;
  const nowKey = getMadridNowKey(now);
  const today = nowKey.slice(0, 10);
  if (filter === "today") return task.dueDate === today;
  if (filter === "upcoming") return task.dueDate > today;
  return taskDeadlineKey(task) < nowKey;
}

export function compareTasks<T extends TaskSchedule & { priority?: string | null }>(
  a: T,
  b: T,
  sort: TaskSort,
  now: Date = new Date(),
): number {
  const deadline = taskDeadlineKey(a).localeCompare(taskDeadlineKey(b));
  if (sort === "deadline") return deadline || a.status.localeCompare(b.status);
  if (sort === "status") {
    const statusDelta = (STATUS_ORDER[a.status as TaskStatus] ?? 9) - (STATUS_ORDER[b.status as TaskStatus] ?? 9);
    return statusDelta || deadline;
  }
  if (sort === "priority") {
    const priorityDelta = (a.priority ? PRIORITY_ORDER[a.priority as TaskPriority] ?? 9 : 9)
      - (b.priority ? PRIORITY_ORDER[b.priority as TaskPriority] ?? 9 : 9);
    return priorityDelta || deadline;
  }
  const doneDelta = (a.status === "completed" ? 1 : 0) - (b.status === "completed" ? 1 : 0);
  if (doneDelta) return doneDelta;
  const overdueDelta = (isTaskOverdue(a, now) ? 0 : 1) - (isTaskOverdue(b, now) ? 0 : 1);
  return overdueDelta || deadline;
}

const optionalText = (max: number) => z.union([z.string().max(max), z.null()]).optional();

export const taskWriteSchema = z.object({
  name: z.string().trim().min(1).max(TASK_NAME_MAX),
  notes: optionalText(TASK_NOTES_MAX),
  dueDate: z.string().refine(isValidEventDate),
  dueTime: z.string().trim().refine((value) => normalizeTaskTime(value) !== null),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.union([z.enum(TASK_PRIORITIES), z.null()]).optional(),
  clientId: z.union([z.number().int().positive(), z.null()]).optional(),
  propertyUuid: z.union([z.string().uuid(), z.null()]).optional(),
});

export const taskPatchSchema = taskWriteSchema.partial().refine((value) => Object.keys(value).length > 0, {
  message: "At least one field is required",
});

export type TaskWrite = z.infer<typeof taskWriteSchema>;

export function normalizeTaskWrite(input: TaskWrite): {
  name: string;
  notes: string | null;
  dueDate: string;
  dueTime: string;
  status: TaskStatus;
  priority: TaskPriority | null;
  clientId: number | null;
  propertyUuid: string | null;
} {
  return {
    name: input.name.trim(),
    notes: input.notes?.trim() ? input.notes.trim() : null,
    dueDate: input.dueDate,
    dueTime: normalizeTaskTime(input.dueTime)!,
    status: input.status ?? "todo",
    priority: input.priority ?? null,
    clientId: input.clientId ?? null,
    propertyUuid: input.propertyUuid ?? null,
  };
}

export function nextCompletedAt(
  existing: { status: string; completedAt: Date | null },
  nextStatus: string,
  now: Date = new Date(),
): Date | null {
  if (nextStatus !== "completed") return null;
  if (existing.status === "completed" && existing.completedAt) return existing.completedAt;
  return now;
}
