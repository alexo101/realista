import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DndProvider, useDrag, useDrop } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { ArrowUpDown, SlidersHorizontal, LayoutGrid, List, MapPin, Pencil, Plus, Trash2, User } from "lucide-react";
import { TASK_PRIORITIES, TASK_QUICK_FILTERS, TASK_SORTS, TASK_STATUSES, type TaskPriority, type TaskQuickFilter, type TaskSort, type TaskStatus } from "@shared/tasks";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/contexts/language-context";
import {
  TaskDetailDialog,
  TaskFormDialog,
  TaskIndicators,
  clientLabel,
  formatTaskDeadline,
  invalidateAgentTaskViews,
  propertyLabel,
  taskPriorityLabel,
  taskStatusLabel,
  type TaskRecord,
} from "@/components/tasks/TaskUi";

const ANY = "__any__";
const NONE = "__none__";
const TASK_CARD = "CRM_TASK";

function formatTaskDate(dueDate: string) {
  const [year, month, day] = dueDate.split("-");
  return `${day}/${month}/${year}`;
}

type LookupClient = { id: number; name?: string | null; surname?: string | null; email?: string | null };
type LookupProperty = { uuid: string; reference?: string | null; address?: string | null };

export function AgentTasks({ agentId, agentName }: { agentId: number; agentName: string }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [view, setView] = useState<"list" | "board">("list");
  const [expanded, setExpanded] = useState(false);
  const [quick, setQuick] = useState<TaskQuickFilter>("all");
  const [sort, setSort] = useState<TaskSort>("workload");
  const [status, setStatus] = useState<string>(ANY);
  const [priority, setPriority] = useState<string>(ANY);
  const [dueFrom, setDueFrom] = useState("");
  const [dueTo, setDueTo] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TaskRecord | null>(null);
  const [selected, setSelected] = useState<TaskRecord | null>(null);
  const [pendingDelete, setPendingDelete] = useState<TaskRecord | null>(null);

  const { data: clients = [] } = useQuery<LookupClient[]>({
    queryKey: ["/api/agents", agentId, "clients"],
    queryFn: async () => {
      const response = await fetch(`/api/agents/${agentId}/clients`);
      if (!response.ok) throw new Error("Failed to fetch clients");
      return response.json();
    },
  });
  const { data: agent } = useQuery<{ agencyId?: number | null }>({
    queryKey: ["/api/agents", agentId],
    queryFn: async () => {
      const response = await fetch(`/api/agents/${agentId}`);
      if (!response.ok) throw new Error("Failed to fetch agent");
      return response.json();
    },
  });
  const { data: properties = [] } = useQuery<LookupProperty[]>({
    queryKey: agent?.agencyId ? ["/api/agencies", agent.agencyId, "properties"] : ["/api/agents", agentId, "properties"],
    enabled: agent !== undefined,
    queryFn: async () => {
      const url = agent?.agencyId ? `/api/agencies/${agent.agencyId}/properties` : `/api/agents/${agentId}/properties`;
      const response = await fetch(url);
      if (!response.ok) throw new Error("Failed to fetch properties");
      return response.json();
    },
  });

  const pageSize = view === "board" ? 100 : 20;
  const filters = {
    quick,
    sort,
    status,
    priority,
    dueFrom,
    dueTo,
    page,
    view,
  };
  const { data, isLoading, isError, refetch } = useQuery<{ tasks: TaskRecord[]; total: number; counts: Record<TaskQuickFilter, number> }>({
    queryKey: ["/api/agents", agentId, "tasks", filters],
    queryFn: async () => {
      const params = new URLSearchParams({ quick, sort });
      if (status !== ANY) params.set("status", status);
      if (priority === NONE) params.set("priority", "none");
      else if (priority !== ANY) params.set("priority", priority);
      if (dueFrom) params.set("dueFrom", dueFrom);
      if (dueTo) params.set("dueTo", dueTo);
      const loadPage = async (pageNumber: number, limit: number) => {
        params.set("page", String(pageNumber));
        params.set("limit", String(limit));
        const response = await fetch(`/api/agents/${agentId}/tasks?${params.toString()}`);
        if (!response.ok) throw new Error("Failed to fetch tasks");
        return response.json() as Promise<{ tasks: TaskRecord[]; total: number; counts: Record<TaskQuickFilter, number> }>;
      };
      return loadPage(page, pageSize);
    },
  });

  const tasks = data?.tasks ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    if (data && page > totalPages) setPage(totalPages);
  }, [data, page, totalPages]);

  const remove = useMutation({
    mutationFn: async (task: TaskRecord) => apiRequest("DELETE", `/api/agent-tasks/${task.id}`),
    onSuccess: () => {
      invalidateAgentTaskViews(queryClient, agentId);
      toast({ title: t("tasks.deleted") });
      setPendingDelete(null);
    },
    onError: (error: Error) => {
      toast({ title: t("tasks.delete_error"), description: error.message, variant: "destructive" });
    },
  });

  const changeStatus = useMutation({
    mutationFn: async ({ task, status: next }: { task: TaskRecord; status: TaskStatus }) => {
      if (task.status === next) return task;
      return apiRequest("PATCH", `/api/agent-tasks/${task.id}`, { status: next }) as Promise<TaskRecord>;
    },
    onSuccess: () => invalidateAgentTaskViews(queryClient, agentId),
    onError: (error: Error) => {
      toast({ title: t("tasks.save_error"), description: error.message, variant: "destructive" });
    },
  });

  const clearFilters = () => {
    setQuick("all");
    setStatus(ANY);
    setPriority(ANY);
    setDueFrom("");
    setDueTo("");
    setPage(1);
  };
  const hasAdvancedFilters = status !== ANY || priority !== ANY || dueFrom !== "" || dueTo !== "";

  return (
    <div className="w-full min-w-0 space-y-4 md:space-y-6">
      <div className="flex min-w-0 flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold md:text-3xl">{t("tasks.title")}</h1>
          <p className="text-sm text-muted-foreground md:text-base">{t("tasks.subtitle")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex items-center rounded-md border p-0.5">
            <Button type="button" variant={view === "list" ? "default" : "ghost"} size="icon" className="h-8 w-8" aria-label={t("tasks.list_aria")} onClick={() => { setView("list"); setPage(1); }}>
              <List className="h-4 w-4" />
            </Button>
            <Button type="button" variant={view === "board" ? "default" : "ghost"} size="icon" className="h-8 w-8" aria-label={t("tasks.board_aria")} onClick={() => { setView("board"); setPage(1); }}>
              <LayoutGrid className="h-4 w-4" />
            </Button>
          </div>
          <Button type="button" onClick={() => setCreating(true)} data-testid="button-new-task">
            <Plus className="mr-2 h-4 w-4" />{t("tasks.new")}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-5 border-b text-sm text-muted-foreground">
        <div className="flex max-w-full gap-5 overflow-x-auto" role="group" aria-label={t("tasks.quick.all")}>
          {TASK_QUICK_FILTERS.map(filter => (
            <button key={filter} type="button" aria-pressed={quick === filter}
              className="flex items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent py-3 hover:text-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
              onClick={() => { setQuick(filter); setPage(1); }} data-testid={`filter-task-${filter}`}>
              {t(`tasks.quick.${filter}`)}
              <span className={`text-xs tabular-nums ${filter === "overdue" && data?.counts?.overdue ? "text-orange-700" : "text-muted-foreground"}`}>{data?.counts?.[filter] ?? "–"}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-4">
          <Select value={sort} onValueChange={value => { setSort(value as TaskSort); setPage(1); }}>
            <SelectTrigger aria-label={t("tasks.sort")} className="w-auto gap-1.5 border-0 bg-transparent px-0 shadow-none hover:text-foreground [&>svg:last-child]:hidden"><ArrowUpDown size={14}/><SelectValue /></SelectTrigger>
            <SelectContent>
              {TASK_SORTS.map(option => <SelectItem key={option} value={option}>{t(`tasks.sort.${option}`)}</SelectItem>)}
            </SelectContent>
          </Select>
          <button type="button" aria-expanded={expanded} className="flex items-center gap-1.5 py-2 hover:text-foreground aria-expanded:text-foreground" onClick={() => setExpanded(!expanded)}>
            <SlidersHorizontal size={14}/>{t("tasks.filters")}
            {hasAdvancedFilters && <span className="h-2 w-2 rounded-full bg-primary"/>}
          </button>
          {(hasAdvancedFilters || quick !== "all") && <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={clearFilters}>{t("tasks.filters.clear")}</Button>}
        </div>
      </div>
      {expanded && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div>
          <Label className="text-xs" htmlFor="task-filter-status">{t("tasks.filters.status")}</Label>
          <Select value={status} onValueChange={(value) => { setStatus(value); setPage(1); }}>
            <SelectTrigger id="task-filter-status" className="h-9 px-2 text-xs sm:text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("tasks.filters.any")}</SelectItem>
              {TASK_STATUSES.map((option) => <SelectItem key={option} value={option}>{taskStatusLabel(option, t)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs" htmlFor="task-filter-priority">{t("tasks.filters.priority")}</Label>
          <Select value={priority} onValueChange={(value) => { setPriority(value); setPage(1); }}>
            <SelectTrigger id="task-filter-priority" className="h-9 px-2 text-xs sm:text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("tasks.filters.any")}</SelectItem>
              <SelectItem value={NONE}>{t("tasks.no_priority")}</SelectItem>
              {TASK_PRIORITIES.map((option) => <SelectItem key={option} value={option}>{taskPriorityLabel(option, t)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs" htmlFor="task-due-from">{t("tasks.filters.due_from")}</Label>
          <Input className="h-9 min-w-0 px-2 text-xs sm:text-sm" id="task-due-from" type="date" value={dueFrom} onChange={(event) => { setDueFrom(event.target.value); setPage(1); }} />
        </div>
        <div>
          <Label className="text-xs" htmlFor="task-due-to">{t("tasks.filters.due_to")}</Label>
          <Input className="h-9 min-w-0 px-2 text-xs sm:text-sm" id="task-due-to" type="date" value={dueTo} onChange={(event) => { setDueTo(event.target.value); setPage(1); }} />
        </div>
      </div>}

      {isLoading && <p className="text-sm text-muted-foreground">{t("tasks.loading")}</p>}
      {isError && (
        <div className="space-y-2">
          <p className="text-sm text-destructive">{t("tasks.error")}</p>
          <Button type="button" variant="outline" onClick={() => refetch()}>{t("tasks.retry")}</Button>
        </div>
      )}
      {!isLoading && !isError && tasks.length === 0 && (
        <Card><CardContent className="py-8 text-center text-muted-foreground">{t("tasks.empty")}</CardContent></Card>
      )}

      {view === "list" && tasks.length > 0 && (
        <>
          <div className="space-y-3 md:hidden">
            {tasks.map((task) => (
              <Card key={task.id}>
                <CardContent className="p-4">
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div>
                      <div className="text-lg font-semibold">{formatTaskDate(task.dueDate)}</div>
                      <div className="text-sm text-muted-foreground">{task.dueTime}</div>
                    </div>
                    <Badge variant="outline">{taskStatusLabel(task.status, t)}</Badge>
                  </div>
                  <div className="mb-3">
                    <Badge className="bg-purple-100 text-purple-800 hover:bg-purple-100">{t("calendar.task")}</Badge>
                    <button type="button" className="mt-1 block text-left font-medium" onClick={() => setSelected(task)}>{task.name}</button>
                    <div className="mt-1 text-xs text-muted-foreground">{taskPriorityLabel(task.priority, t)}</div>
                    <TaskIndicators task={task} />
                  </div>
                  <div className="mb-2 flex items-start gap-2 text-sm">
                    <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <span className={task.propertyUuid ? "" : "text-muted-foreground"}>
                      {propertyLabel(properties.find((property) => property.uuid === task.propertyUuid), t("tasks.no_property"))}
                    </span>
                  </div>
                  <div className="mb-3 flex items-center gap-2 text-sm">
                    <User className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <span className={task.clientId ? "" : "text-muted-foreground"}>
                      {clientLabel(clients.find((client) => client.id === task.clientId), t("tasks.no_client"))}
                    </span>
                  </div>
                  <div className="flex justify-end gap-2 border-t pt-2">
                    <TaskRowActions task={task} onEdit={() => setEditing(task)} onDelete={() => setPendingDelete(task)} />
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
          <Card className="hidden md:block">
            <CardContent className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b">
                    <th className="p-2 text-left">{t("calendar.date")} {t("calendar.time").toLowerCase()}</th>
                    <th className="p-2 text-left">{t("calendar.type")}</th>
                    <th className="p-2 text-left">{t("calendar.property")}</th>
                    <th className="p-2 text-left">{t("calendar.contact")}</th>
                    <th className="p-2 text-left">{t("calendar.status")}</th>
                    <th className="p-2 text-left">{t("calendar.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => (
                    <tr key={task.id} className="border-b hover:bg-gray-50">
                      <td className="p-2">
                        <div className="flex flex-col">
                          <span className="font-medium">{formatTaskDate(task.dueDate)}</span>
                          <span className="text-sm text-muted-foreground">{task.dueTime}</span>
                        </div>
                      </td>
                      <td className="p-2">
                        <Badge className="bg-purple-100 text-purple-800 hover:bg-purple-100">{t("calendar.task")}</Badge>
                        <button type="button" className="mt-1 block text-left text-sm font-medium hover:text-primary" onClick={() => setSelected(task)}>{task.name}</button>
                        <div className="mt-1 text-xs text-muted-foreground">{taskPriorityLabel(task.priority, t)}</div>
                        <TaskIndicators task={task} />
                      </td>
                      <td className="p-2">
                        <span className={task.propertyUuid ? "text-sm" : "text-sm text-muted-foreground"}>
                          {propertyLabel(properties.find((property) => property.uuid === task.propertyUuid), t("tasks.no_property"))}
                        </span>
                      </td>
                      <td className="p-2">
                        <span className={task.clientId ? "text-sm" : "text-sm text-muted-foreground"}>
                          {clientLabel(clients.find((client) => client.id === task.clientId), t("tasks.no_client"))}
                        </span>
                      </td>
                      <td className="p-2"><Badge variant="outline">{taskStatusLabel(task.status, t)}</Badge></td>
                      <td className="p-2"><TaskRowActions task={task} onEdit={() => setEditing(task)} onDelete={() => setPendingDelete(task)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}

      {view === "board" && !isLoading && !isError && (
        <DndProvider backend={HTML5Backend}>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {TASK_STATUSES.map((column) => (
              <TaskColumn
                key={column}
                status={column}
                tasks={tasks.filter((task) => task.status === column)}
                clients={clients}
                properties={properties}
                onOpen={setSelected}
                onStatus={(task, next) => changeStatus.mutate({ task, status: next })}
              />
            ))}
          </div>
        </DndProvider>
      )}

      {!isLoading && !isError && totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">{t("tasks.page", { current: page, total: totalPages, count: total })}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>{t("tasks.previous")}</Button>
            <Button type="button" variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)}>{t("tasks.next")}</Button>
          </div>
        </div>
      )}

      <TaskFormDialog open={creating} onOpenChange={setCreating} agentId={agentId} />
      <TaskFormDialog open={!!editing} onOpenChange={(open) => { if (!open) setEditing(null); }} agentId={agentId} task={editing} />
      <TaskDetailDialog task={selected} agentId={agentId} agentName={agentName} onClose={() => setSelected(null)} onChange={(next) => setSelected(next)} />
      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => { if (!open && !remove.isPending) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("tasks.confirm_delete")}</AlertDialogTitle>
            <AlertDialogDescription>{t("tasks.confirm_delete_description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingDelete && remove.mutate(pendingDelete)} className="bg-red-600 hover:bg-red-700">{t("tasks.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function TaskRowActions({ task, onEdit, onDelete }: { task: TaskRecord; onEdit: () => void; onDelete: () => void }) {
  const { t } = useLanguage();
  return (
    <div className="flex gap-1">
      <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-blue-600 hover:bg-blue-50 hover:text-blue-800" aria-label={t("tasks.edit")} title={t("tasks.edit")} onClick={onEdit} data-testid={`button-edit-task-${task.id}`}>
        <Pencil className="h-4 w-4" />
      </Button>
      <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-red-600 hover:bg-red-50 hover:text-red-800" aria-label={t("tasks.delete")} title={t("tasks.delete")} onClick={onDelete} data-testid={`button-delete-task-${task.id}`}>
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

function TaskColumn({
  status,
  tasks,
  clients,
  properties,
  onOpen,
  onStatus,
}: {
  status: TaskStatus;
  tasks: TaskRecord[];
  clients: LookupClient[];
  properties: LookupProperty[];
  onOpen: (task: TaskRecord) => void;
  onStatus: (task: TaskRecord, status: TaskStatus) => void;
}) {
  const { t } = useLanguage();
  const [, drop] = useDrop(() => ({
    accept: TASK_CARD,
    drop: (item: { task: TaskRecord }) => onStatus(item.task, status),
  }), [onStatus, status]);

  return (
    <section ref={drop} className="min-h-48 rounded-lg border bg-muted/30 p-3" aria-label={taskStatusLabel(status, t)}>
      <h2 className="mb-3 font-semibold">{taskStatusLabel(status, t)}</h2>
      <div className="space-y-2">
        {tasks.map((task) => (
          <TaskCard key={task.id} task={task} clients={clients} properties={properties} onOpen={onOpen} onStatus={onStatus} />
        ))}
      </div>
    </section>
  );
}

function TaskCard({
  task,
  clients,
  properties,
  onOpen,
  onStatus,
}: {
  task: TaskRecord;
  clients: LookupClient[];
  properties: LookupProperty[];
  onOpen: (task: TaskRecord) => void;
  onStatus: (task: TaskRecord, status: TaskStatus) => void;
}) {
  const { t } = useLanguage();
  const [{ isDragging }, drag] = useDrag(() => ({
    type: TASK_CARD,
    item: { task },
    collect: (monitor) => ({ isDragging: monitor.isDragging() }),
  }), [task]);

  return (
    <article ref={drag} className={`space-y-2 rounded-md border bg-background p-3 ${isDragging ? "opacity-50" : ""}`}>
      <button type="button" className="text-left font-medium" onClick={() => onOpen(task)}>{task.name}</button>
      <p className="text-sm">{formatTaskDeadline(task.dueDate, task.dueTime)}</p>
      <p className="text-sm text-muted-foreground">{clientLabel(clients.find((client) => client.id === task.clientId), t("tasks.no_client"))}</p>
      <p className="text-sm text-muted-foreground">{propertyLabel(properties.find((property) => property.uuid === task.propertyUuid), t("tasks.no_property"))}</p>
      <p className="text-sm">{taskPriorityLabel(task.priority, t)}</p>
      <TaskIndicators task={task} />
      <label className="sr-only" htmlFor={`task-status-${task.id}`}>{t("tasks.board_move")}</label>
      <Select value={task.status} onValueChange={(value) => onStatus(task, value as TaskStatus)}>
        <SelectTrigger id={`task-status-${task.id}`} aria-label={t("tasks.board_move")}><SelectValue /></SelectTrigger>
        <SelectContent>
          {TASK_STATUSES.map((option) => <SelectItem key={option} value={option}>{taskStatusLabel(option, t)}</SelectItem>)}
        </SelectContent>
      </Select>
    </article>
  );
}
