import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DndProvider, useDrag, useDrop } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { LayoutGrid, List, Pencil, Plus, Trash2 } from "lucide-react";
import { TASK_PRIORITIES, TASK_QUICK_FILTERS, TASK_SORTS, TASK_STATUSES, type TaskPriority, type TaskQuickFilter, type TaskSort, type TaskStatus } from "@shared/tasks";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Card, CardContent } from "@/components/ui/card";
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

type LookupClient = { id: number; name?: string | null; surname?: string | null; email?: string | null };
type LookupProperty = { uuid: string; reference?: string | null; address?: string | null };

export function AgentTasks({ agentId, agentName }: { agentId: number; agentName: string }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [view, setView] = useState<"list" | "board">("list");
  const [quick, setQuick] = useState<TaskQuickFilter>("all");
  const [sort, setSort] = useState<TaskSort>("workload");
  const [status, setStatus] = useState<string>(ANY);
  const [priority, setPriority] = useState<string>(ANY);
  const [dueFrom, setDueFrom] = useState("");
  const [dueTo, setDueTo] = useState("");
  const [clientId, setClientId] = useState(ANY);
  const [propertyUuid, setPropertyUuid] = useState(ANY);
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

  const filters = {
    quick,
    sort,
    status,
    priority,
    dueFrom,
    dueTo,
    clientId,
    propertyUuid,
    page,
    view,
  };
  const { data, isLoading, isError, refetch } = useQuery<{ tasks: TaskRecord[]; total: number }>({
    queryKey: ["/api/agents", agentId, "tasks", filters],
    queryFn: async () => {
      const params = new URLSearchParams({ quick, sort });
      if (status !== ANY) params.set("status", status);
      if (priority === NONE) params.set("priority", "none");
      else if (priority !== ANY) params.set("priority", priority);
      if (dueFrom) params.set("dueFrom", dueFrom);
      if (dueTo) params.set("dueTo", dueTo);
      if (clientId !== ANY) params.set("clientId", clientId);
      if (propertyUuid !== ANY) params.set("propertyUuid", propertyUuid);
      const loadPage = async (pageNumber: number, limit: number) => {
        params.set("page", String(pageNumber));
        params.set("limit", String(limit));
        const response = await fetch(`/api/agents/${agentId}/tasks?${params.toString()}`);
        if (!response.ok) throw new Error("Failed to fetch tasks");
        return response.json() as Promise<{ tasks: TaskRecord[]; total: number }>;
      };
      if (view !== "board") return loadPage(page, 20);
      const first = await loadPage(1, 200);
      const tasks = [...first.tasks];
      let nextPage = 2;
      while (tasks.length < first.total && nextPage <= 10) {
        const more = await loadPage(nextPage, 200);
        tasks.push(...more.tasks);
        nextPage += 1;
      }
      return { tasks, total: first.total };
    },
  });

  const tasks = data?.tasks ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 20));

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
    setClientId(ANY);
    setPropertyUuid(ANY);
    setPage(1);
  };

  return (
    <div className="w-full min-w-0 space-y-4 md:space-y-6">
      <div className="flex min-w-0 flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold md:text-3xl">{t("tasks.title")}</h1>
          <p className="text-sm text-muted-foreground md:text-base">{t("tasks.subtitle")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex items-center rounded-md border p-0.5">
            <Button type="button" variant={view === "list" ? "default" : "ghost"} size="icon" className="h-8 w-8" aria-label={t("tasks.list_aria")} onClick={() => setView("list")}>
              <List className="h-4 w-4" />
            </Button>
            <Button type="button" variant={view === "board" ? "default" : "ghost"} size="icon" className="h-8 w-8" aria-label={t("tasks.board_aria")} onClick={() => setView("board")}>
              <LayoutGrid className="h-4 w-4" />
            </Button>
          </div>
          <Button type="button" onClick={() => setCreating(true)} data-testid="button-new-task">
            <Plus className="mr-2 h-4 w-4" />{t("tasks.new")}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label={t("tasks.quick.all")}>
        {TASK_QUICK_FILTERS.map((filter) => (
          <Button
            key={filter}
            type="button"
            size="sm"
            variant={quick === filter ? "default" : "outline"}
            aria-pressed={quick === filter}
            onClick={() => { setQuick(filter); setPage(1); }}
            data-testid={`filter-task-${filter}`}
          >
            {t(`tasks.quick.${filter}`)}
          </Button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Label htmlFor="task-sort">{t("tasks.sort")}</Label>
          <Select value={sort} onValueChange={(value) => { setSort(value as TaskSort); setPage(1); }}>
            <SelectTrigger id="task-sort"><SelectValue /></SelectTrigger>
            <SelectContent>
              {TASK_SORTS.map((option) => <SelectItem key={option} value={option}>{t(`tasks.sort.${option}`)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="task-filter-status">{t("tasks.filters.status")}</Label>
          <Select value={status} onValueChange={(value) => { setStatus(value); setPage(1); }}>
            <SelectTrigger id="task-filter-status"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("tasks.filters.any")}</SelectItem>
              {TASK_STATUSES.map((option) => <SelectItem key={option} value={option}>{taskStatusLabel(option, t)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="task-filter-priority">{t("tasks.filters.priority")}</Label>
          <Select value={priority} onValueChange={(value) => { setPriority(value); setPage(1); }}>
            <SelectTrigger id="task-filter-priority"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("tasks.filters.any")}</SelectItem>
              <SelectItem value={NONE}>{t("tasks.no_priority")}</SelectItem>
              {TASK_PRIORITIES.map((option) => <SelectItem key={option} value={option}>{taskPriorityLabel(option, t)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="task-filter-client">{t("tasks.filters.client")}</Label>
          <Select value={clientId} onValueChange={(value) => { setClientId(value); setPage(1); }}>
            <SelectTrigger id="task-filter-client"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("tasks.filters.any")}</SelectItem>
              {clients.map((client) => <SelectItem key={client.id} value={String(client.id)}>{clientLabel(client, t("tasks.column.client"))}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="task-filter-property">{t("tasks.filters.property")}</Label>
          <Select value={propertyUuid} onValueChange={(value) => { setPropertyUuid(value); setPage(1); }}>
            <SelectTrigger id="task-filter-property"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("tasks.filters.any")}</SelectItem>
              {properties.map((property) => <SelectItem key={property.uuid} value={property.uuid}>{propertyLabel(property, t("tasks.column.property"))}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="task-due-from">{t("tasks.filters.due_from")}</Label>
          <Input id="task-due-from" type="date" value={dueFrom} onChange={(event) => { setDueFrom(event.target.value); setPage(1); }} />
        </div>
        <div>
          <Label htmlFor="task-due-to">{t("tasks.filters.due_to")}</Label>
          <Input id="task-due-to" type="date" value={dueTo} onChange={(event) => { setDueTo(event.target.value); setPage(1); }} />
        </div>
        <div className="flex items-end">
          <Button type="button" variant="outline" onClick={clearFilters}>{t("tasks.filters.clear")}</Button>
        </div>
      </div>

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
                <CardContent className="space-y-2 p-4">
                  <button type="button" className="text-left font-semibold" onClick={() => setSelected(task)}>{task.name}</button>
                  <TaskIndicators task={task} />
                  <p>{formatTaskDeadline(task.dueDate, task.dueTime)}</p>
                  <p>{clientLabel(clients.find((client) => client.id === task.clientId), t("tasks.no_client"))}</p>
                  <p>{propertyLabel(properties.find((property) => property.uuid === task.propertyUuid), t("tasks.no_property"))}</p>
                  <p>{taskPriorityLabel(task.priority, t)} · {taskStatusLabel(task.status, t)}</p>
                  <TaskRowActions task={task} onEdit={() => setEditing(task)} onDelete={() => setPendingDelete(task)} />
                </CardContent>
              </Card>
            ))}
          </div>
          <Card className="hidden md:block">
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="p-3">{t("tasks.column.task")}</th>
                    <th className="p-3">{t("tasks.column.due")}</th>
                    <th className="p-3">{t("tasks.column.client")}</th>
                    <th className="p-3">{t("tasks.column.property")}</th>
                    <th className="p-3">{t("tasks.column.priority")}</th>
                    <th className="p-3">{t("tasks.column.status")}</th>
                    <th className="p-3">{t("tasks.column.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => (
                    <tr key={task.id} className="border-b">
                      <td className="p-3">
                        <button type="button" className="text-left font-medium text-primary hover:underline" onClick={() => setSelected(task)}>{task.name}</button>
                        <div className="mt-1"><TaskIndicators task={task} /></div>
                      </td>
                      <td className="p-3">{formatTaskDeadline(task.dueDate, task.dueTime)}</td>
                      <td className="p-3">{clientLabel(clients.find((client) => client.id === task.clientId), t("tasks.no_client"))}</td>
                      <td className="p-3">{propertyLabel(properties.find((property) => property.uuid === task.propertyUuid), t("tasks.no_property"))}</td>
                      <td className="p-3">{taskPriorityLabel(task.priority, t)}</td>
                      <td className="p-3">{taskStatusLabel(task.status, t)}</td>
                      <td className="p-3"><TaskRowActions task={task} onEdit={() => setEditing(task)} onDelete={() => setPendingDelete(task)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
          {totalPages > 1 && (
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">{t("tasks.page", { current: page, total: totalPages, count: total })}</p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>{t("tasks.previous")}</Button>
                <Button type="button" variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)}>{t("tasks.next")}</Button>
              </div>
            </div>
          )}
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
      <Button type="button" size="icon" variant="ghost" aria-label={t("tasks.edit")} title={t("tasks.edit")} onClick={onEdit} data-testid={`button-edit-task-${task.id}`}>
        <Pencil className="h-4 w-4" />
      </Button>
      <Button type="button" size="icon" variant="ghost" aria-label={t("tasks.delete")} title={t("tasks.delete")} onClick={onDelete} data-testid={`button-delete-task-${task.id}`}>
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
