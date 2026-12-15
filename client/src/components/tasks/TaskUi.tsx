import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { format } from "date-fns";
import { Check, ChevronsUpDown, ListTodo, Pencil, Plus, Trash2 } from "lucide-react";
import { TASK_PRIORITIES, TASK_STATUSES, isTaskDueToday, isTaskOverdue, type TaskPriority, type TaskStatus } from "@shared/tasks";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/contexts/language-context";
import { cn } from "@/lib/utils";

export type TaskRecord = {
  id: number;
  agentId: number;
  agencyId: number | null;
  name: string;
  notes: string | null;
  dueDate: string;
  dueTime: string;
  status: string;
  priority: string | null;
  clientId: number | null;
  propertyUuid: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

type NamedClient = { id: number; name?: string | null; surname?: string | null; email?: string | null };
type NamedProperty = { uuid: string; reference?: string | null; address?: string | null };

const NONE = "__none__";

export function invalidateAgentTaskViews(queryClient: QueryClient, agentId: number) {
  queryClient.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return key[0] === "/api/agents" && key[1] === agentId &&
        (key[2] === "tasks" || key[2] === "calendar-items" || key[2] === "events");
    },
  });
}

export function clientLabel(client: NamedClient | undefined, fallback: string) {
  if (!client) return fallback;
  const name = `${client.name || ""} ${client.surname || ""}`.trim();
  return name || client.email || fallback;
}

export function propertyLabel(property: NamedProperty | undefined, fallback: string) {
  if (!property) return fallback;
  return [property.reference, property.address].filter(Boolean).join(" — ") || fallback;
}

export function formatTaskDeadline(dueDate: string, dueTime: string) {
  const [year, month, day] = dueDate.split("-");
  return `${day}/${month}/${year} ${dueTime}`;
}

export function formatTaskTimestamp(value: string | null | undefined) {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return format(parsed, "dd/MM/yyyy HH:mm");
}

export function TaskIndicators({ task }: { task: Pick<TaskRecord, "dueDate" | "dueTime" | "status" | "priority"> }) {
  const { t } = useLanguage();
  const overdue = isTaskOverdue(task);
  const dueToday = task.status !== "completed" && isTaskDueToday(task);
  const high = task.priority === "high";
  const completed = task.status === "completed";
  if (!overdue && !dueToday && !high && !completed) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {overdue && <Badge variant="outline">{t("tasks.indicator.overdue")}</Badge>}
      {dueToday && <Badge variant="outline">{t("tasks.indicator.due_today")}</Badge>}
      {high && <Badge variant="outline">{t("tasks.priority.high")}</Badge>}
      {completed && <Badge variant="outline">{t("tasks.status.completed")}</Badge>}
    </span>
  );
}

export function taskStatusLabel(status: string, t: (key: string) => string) {
  if (status === "in_progress") return t("tasks.status.in_progress");
  if (status === "completed") return t("tasks.status.completed");
  return t("tasks.status.todo");
}

export function taskPriorityLabel(priority: string | null, t: (key: string) => string) {
  if (priority === "low") return t("tasks.priority.low");
  if (priority === "medium") return t("tasks.priority.medium");
  if (priority === "high") return t("tasks.priority.high");
  return t("tasks.no_priority");
}

function useTaskLookups(agentId: number) {
  const { data: agent } = useQuery<{ agencyId?: number | null; name?: string; surname?: string }>({
    queryKey: ["/api/agents", agentId],
    queryFn: async () => {
      const response = await fetch(`/api/agents/${agentId}`);
      if (!response.ok) throw new Error("Failed to fetch agent");
      return response.json();
    },
  });
  const { data: clients = [] } = useQuery<NamedClient[]>({
    queryKey: ["/api/agents", agentId, "clients"],
    queryFn: async () => {
      const response = await fetch(`/api/agents/${agentId}/clients`);
      if (!response.ok) throw new Error("Failed to fetch clients");
      return response.json();
    },
  });
  const { data: properties = [] } = useQuery<NamedProperty[]>({
    queryKey: agent?.agencyId
      ? ["/api/agencies", agent.agencyId, "properties"]
      : ["/api/agents", agentId, "properties"],
    enabled: agent !== undefined,
    queryFn: async () => {
      const url = agent?.agencyId
        ? `/api/agencies/${agent.agencyId}/properties`
        : `/api/agents/${agentId}/properties`;
      const response = await fetch(url);
      if (!response.ok) throw new Error("Failed to fetch properties");
      return response.json();
    },
  });
  return { agent, clients, properties };
}

type TaskFormValues = {
  name: string;
  notes: string;
  dueDate: string;
  dueTime: string;
  status: TaskStatus;
  priority: TaskPriority | "";
  clientId: number | null;
  propertyUuid: string | null;
};

function TaskFormFields({
  agentId,
  task,
  defaultClientId,
  defaultPropertyUuid,
  defaultDate,
  onCancel,
  onSaved,
}: {
  agentId: number;
  task?: TaskRecord | null;
  defaultClientId?: number | null;
  defaultPropertyUuid?: string | null;
  defaultDate?: string;
  onCancel: () => void;
  onSaved: (task: TaskRecord) => void;
}) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { clients, properties } = useTaskLookups(agentId);
  const [clientOpen, setClientOpen] = useState(false);
  const [propertyOpen, setPropertyOpen] = useState(false);
  const [clientSearch, setClientSearch] = useState("");
  const [propertySearch, setPropertySearch] = useState("");

  const schema = z.object({
    name: z.string().trim().min(1, t("tasks.form.required_name")).max(200),
    notes: z.string().max(4000),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t("tasks.form.required_date")),
    dueTime: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/, t("tasks.form.invalid_time")),
    status: z.enum(TASK_STATUSES),
    priority: z.union([z.enum(TASK_PRIORITIES), z.literal("")]),
    clientId: z.number().nullable(),
    propertyUuid: z.string().nullable(),
  });

  const form = useForm<TaskFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: task?.name || "",
      notes: task?.notes || "",
      dueDate: task?.dueDate || defaultDate || "",
      dueTime: task?.dueTime || "",
      status: (TASK_STATUSES.includes(task?.status as TaskStatus) ? task?.status : "todo") as TaskStatus,
      priority: (TASK_PRIORITIES.includes(task?.priority as TaskPriority) ? task?.priority : "") as TaskPriority | "",
      clientId: task?.clientId ?? defaultClientId ?? null,
      propertyUuid: task?.propertyUuid ?? defaultPropertyUuid ?? null,
    },
  });

  useEffect(() => {
    form.reset({
      name: task?.name || "",
      notes: task?.notes || "",
      dueDate: task?.dueDate || defaultDate || "",
      dueTime: task?.dueTime || "",
      status: (TASK_STATUSES.includes(task?.status as TaskStatus) ? task?.status : "todo") as TaskStatus,
      priority: (TASK_PRIORITIES.includes(task?.priority as TaskPriority) ? task?.priority : "") as TaskPriority | "",
      clientId: task?.clientId ?? defaultClientId ?? null,
      propertyUuid: task?.propertyUuid ?? defaultPropertyUuid ?? null,
    });
  }, [task, defaultClientId, defaultPropertyUuid, defaultDate, form]);

  const save = useMutation({
    mutationFn: async (values: TaskFormValues) => {
      const payload = {
        name: values.name.trim(),
        notes: values.notes.trim() ? values.notes.trim() : null,
        dueDate: values.dueDate,
        dueTime: values.dueTime.slice(0, 5),
        status: values.status,
        priority: values.priority || null,
        clientId: values.clientId,
        propertyUuid: values.propertyUuid,
      };
      if (task) return apiRequest("PATCH", `/api/agent-tasks/${task.id}`, payload) as Promise<TaskRecord>;
      return apiRequest("POST", "/api/agent-tasks", payload) as Promise<TaskRecord>;
    },
    onSuccess: (saved) => {
      invalidateAgentTaskViews(queryClient, agentId);
      toast({ title: task ? t("tasks.updated") : t("tasks.created") });
      onSaved(saved);
    },
    onError: (error: Error) => {
      toast({ title: t("tasks.save_error"), description: error.message, variant: "destructive" });
    },
  });

  const filteredClients = clients.filter((client) => {
    const haystack = `${client.name || ""} ${client.surname || ""} ${client.email || ""}`.toLowerCase();
    return haystack.includes(clientSearch.toLowerCase());
  });
  const filteredProperties = properties.filter((property) => {
    const haystack = `${property.reference || ""} ${property.address || ""}`.toLowerCase();
    return haystack.includes(propertySearch.toLowerCase());
  });

  return (
    <Form {...form}>
      <form className="space-y-4" onSubmit={form.handleSubmit((values) => save.mutate(values))}>
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("tasks.form.name")}</FormLabel>
              <FormControl>
                <Input {...field} placeholder={t("tasks.form.name_placeholder")} data-testid="input-task-name" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="dueDate"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("tasks.form.date")}</FormLabel>
                <FormControl>
                  <Input type="date" {...field} data-testid="input-task-date" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="dueTime"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("tasks.form.time")}</FormLabel>
                <FormControl>
                  <Input type="time" step={60} {...field} data-testid="input-task-time" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <FormField
          control={form.control}
          name="notes"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("tasks.form.notes")}</FormLabel>
              <FormControl>
                <Textarea {...field} placeholder={t("tasks.form.notes_placeholder")} data-testid="input-task-notes" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="clientId"
          render={({ field }) => (
            <FormItem className="flex flex-col">
              <FormLabel>{t("tasks.form.client")}</FormLabel>
              <Popover open={clientOpen} onOpenChange={setClientOpen}>
                <PopoverTrigger asChild>
                  <FormControl>
                    <Button variant="outline" role="combobox" className={cn("justify-between", !field.value && "text-muted-foreground")} data-testid="button-task-client">
                      {clientLabel(clients.find((client) => client.id === field.value), field.value ? t("tasks.column.client") : t("tasks.no_client"))}
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </FormControl>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0">
                  <Command shouldFilter={false}>
                    <CommandInput placeholder={t("tasks.form.search_client")} value={clientSearch} onValueChange={setClientSearch} />
                    <CommandList>
                      <CommandEmpty>{t("tasks.no_client")}</CommandEmpty>
                      <CommandGroup>
                        <CommandItem value="none" onSelect={() => { field.onChange(null); setClientOpen(false); setClientSearch(""); }}>
                          <Check className={cn("mr-2 h-4 w-4", !field.value ? "opacity-100" : "opacity-0")} />
                          {t("tasks.no_client")}
                        </CommandItem>
                        {filteredClients.map((client) => (
                          <CommandItem key={client.id} value={String(client.id)} onSelect={() => { field.onChange(client.id); setClientOpen(false); setClientSearch(""); }}>
                            <Check className={cn("mr-2 h-4 w-4", field.value === client.id ? "opacity-100" : "opacity-0")} />
                            {clientLabel(client, t("tasks.column.client"))}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="propertyUuid"
          render={({ field }) => (
            <FormItem className="flex flex-col">
              <FormLabel>{t("tasks.form.property")}</FormLabel>
              <Popover open={propertyOpen} onOpenChange={setPropertyOpen}>
                <PopoverTrigger asChild>
                  <FormControl>
                    <Button variant="outline" role="combobox" className={cn("justify-between", !field.value && "text-muted-foreground")} data-testid="button-task-property">
                      <span className="truncate">{propertyLabel(properties.find((property) => property.uuid === field.value), field.value ? t("tasks.column.property") : t("tasks.no_property"))}</span>
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </FormControl>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0">
                  <Command shouldFilter={false}>
                    <CommandInput placeholder={t("tasks.form.search_property")} value={propertySearch} onValueChange={setPropertySearch} />
                    <CommandList>
                      <CommandEmpty>{t("tasks.no_property")}</CommandEmpty>
                      <CommandGroup>
                        <CommandItem value={NONE} onSelect={() => { field.onChange(null); setPropertyOpen(false); setPropertySearch(""); }}>
                          <Check className={cn("mr-2 h-4 w-4", !field.value ? "opacity-100" : "opacity-0")} />
                          {t("tasks.no_property")}
                        </CommandItem>
                        {filteredProperties.map((property) => (
                          <CommandItem key={property.uuid} value={property.uuid} onSelect={() => { field.onChange(property.uuid); setPropertyOpen(false); setPropertySearch(""); }}>
                            <Check className={cn("mr-2 h-4 w-4", field.value === property.uuid ? "opacity-100" : "opacity-0")} />
                            <span className="truncate">{propertyLabel(property, t("tasks.column.property"))}</span>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="priority"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("tasks.form.priority")}</FormLabel>
                <Select value={field.value || NONE} onValueChange={(value) => field.onChange(value === NONE ? "" : value)}>
                  <FormControl>
                    <SelectTrigger data-testid="select-task-priority">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("tasks.no_priority")}</SelectItem>
                    {TASK_PRIORITIES.map((priority) => (
                      <SelectItem key={priority} value={priority}>{taskPriorityLabel(priority, t)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="status"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("tasks.form.status")}</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl>
                    <SelectTrigger data-testid="select-task-status">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {TASK_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>{taskStatusLabel(status, t)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onCancel}>{t("tasks.cancel")}</Button>
          <Button type="submit" disabled={save.isPending} data-testid="button-save-task">
            {save.isPending ? t("tasks.saving") : t("tasks.save")}
          </Button>
        </div>
      </form>
    </Form>
  );
}

export function TaskFormDialog({
  open,
  onOpenChange,
  agentId,
  task,
  defaultClientId,
  defaultPropertyUuid,
  defaultDate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: number;
  task?: TaskRecord | null;
  defaultClientId?: number | null;
  defaultPropertyUuid?: string | null;
  defaultDate?: string;
}) {
  const { t } = useLanguage();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100%-2rem)] max-h-[90vh] max-w-2xl overflow-y-auto p-6 sm:p-7">
        <DialogHeader>
          <DialogTitle>{task ? t("tasks.edit_title") : t("tasks.create_title")}</DialogTitle>
        </DialogHeader>
        {open && (
          <TaskFormFields
            agentId={agentId}
            task={task}
            defaultClientId={defaultClientId}
            defaultPropertyUuid={defaultPropertyUuid}
            defaultDate={defaultDate}
            onCancel={() => onOpenChange(false)}
            onSaved={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function TaskDetailDialog({
  task,
  agentId,
  agentName,
  onClose,
  onChange,
}: {
  task: TaskRecord | null;
  agentId: number;
  agentName: string;
  onClose: () => void;
  onChange?: (task: TaskRecord | null) => void;
}) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { clients, properties } = useTaskLookups(agentId);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => { setEditing(false); }, [task?.id]);

  const updateStatus = useMutation({
    mutationFn: async (status: TaskStatus) => apiRequest("PATCH", `/api/agent-tasks/${task!.id}`, { status }) as Promise<TaskRecord>,
    onSuccess: (saved) => {
      invalidateAgentTaskViews(queryClient, agentId);
      toast({ title: t("tasks.updated") });
      onChange?.(saved);
    },
    onError: (error: Error) => {
      toast({ title: t("tasks.save_error"), description: error.message, variant: "destructive" });
    },
  });

  const remove = useMutation({
    mutationFn: async () => apiRequest("DELETE", `/api/agent-tasks/${task!.id}`),
    onSuccess: () => {
      invalidateAgentTaskViews(queryClient, agentId);
      toast({ title: t("tasks.deleted") });
      setConfirmDelete(false);
      onChange?.(null);
      onClose();
    },
    onError: (error: Error) => {
      toast({ title: t("tasks.delete_error"), description: error.message, variant: "destructive" });
    },
  });

  const client = clients.find((item) => item.id === task?.clientId);
  const property = properties.find((item) => item.uuid === task?.propertyUuid);

  return (
    <>
      <Dialog open={!!task} onOpenChange={(open) => { if (!open) onClose(); }}>
        <DialogContent className="w-[calc(100%-2rem)] max-h-[90vh] max-w-2xl overflow-y-auto p-6 sm:p-7">
          <DialogHeader>
            <DialogTitle>{editing ? t("tasks.edit_title") : t("tasks.detail_title")}</DialogTitle>
          </DialogHeader>
          {task && editing && (
            <TaskFormFields
              agentId={agentId}
              task={task}
              onCancel={() => setEditing(false)}
              onSaved={(saved) => {
                setEditing(false);
                onChange?.(saved);
              }}
            />
          )}
          {task && !editing && (
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold">{task.name}</h2>
                <div className="mt-2"><TaskIndicators task={task} /></div>
              </div>
              <p className="whitespace-pre-wrap text-sm">{task.notes?.trim() ? task.notes : t("tasks.no_notes")}</p>
              <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">{t("tasks.column.due")}</dt>
                  <dd>{formatTaskDeadline(task.dueDate, task.dueTime)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("tasks.column.status")}</dt>
                  <dd>
                    <label className="sr-only" htmlFor="task-detail-status">{t("tasks.board_move")}</label>
                    <Select value={task.status} onValueChange={(status) => updateStatus.mutate(status as TaskStatus)} disabled={updateStatus.isPending}>
                      <SelectTrigger id="task-detail-status" data-testid="select-task-detail-status"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {TASK_STATUSES.map((status) => (
                          <SelectItem key={status} value={status}>{taskStatusLabel(status, t)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("tasks.column.priority")}</dt>
                  <dd>{taskPriorityLabel(task.priority, t)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("tasks.detail.agent")}</dt>
                  <dd>{agentName}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("tasks.column.client")}</dt>
                  <dd>{clientLabel(client, t("tasks.no_client"))}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("tasks.column.property")}</dt>
                  <dd>{propertyLabel(property, t("tasks.no_property"))}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("tasks.detail.created")}</dt>
                  <dd>{formatTaskTimestamp(task.createdAt)}</dd>
                </div>
                {task.completedAt && (
                  <div>
                    <dt className="text-muted-foreground">{t("tasks.detail.completed")}</dt>
                    <dd>{formatTaskTimestamp(task.completedAt)}</dd>
                  </div>
                )}
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(true)} data-testid="button-edit-task">
                  <Pencil className="mr-2 h-4 w-4" />{t("tasks.edit")}
                </Button>
                {task.status !== "completed" ? (
                  <Button type="button" onClick={() => updateStatus.mutate("completed")} disabled={updateStatus.isPending} data-testid="button-complete-task">
                    {t("tasks.complete")}
                  </Button>
                ) : (
                  <Button type="button" variant="outline" onClick={() => updateStatus.mutate("todo")} disabled={updateStatus.isPending} data-testid="button-reopen-task">
                    {t("tasks.reopen")}
                  </Button>
                )}
                <Button type="button" variant="destructive" onClick={() => setConfirmDelete(true)} data-testid="button-delete-task">
                  <Trash2 className="mr-2 h-4 w-4" />{t("tasks.delete")}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("tasks.confirm_delete")}</AlertDialogTitle>
            <AlertDialogDescription>{t("tasks.confirm_delete_description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()} className="bg-red-600 hover:bg-red-700">{t("tasks.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function RelatedTasks({
  agentId,
  agentName,
  clientId,
  propertyUuid,
}: {
  agentId: number;
  agentName: string;
  clientId?: number;
  propertyUuid?: string;
}) {
  const { t } = useLanguage();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<TaskRecord | null>(null);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const { data, isLoading, isError, refetch } = useQuery<{ tasks: TaskRecord[]; total: number }>({
    queryKey: ["/api/agents", agentId, "tasks", { clientId, propertyUuid, page }],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: String(pageSize), page: String(page), sort: "workload" });
      if (clientId) params.set("clientId", String(clientId));
      if (propertyUuid) params.set("propertyUuid", propertyUuid);
      const response = await fetch(`/api/agents/${agentId}/tasks?${params.toString()}`);
      if (!response.ok) throw new Error("Failed to fetch tasks");
      return response.json();
    },
  });
  const tasks = data?.tasks ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">{t("tasks.title")}</h3>
        <Button type="button" onClick={() => setCreating(true)} data-testid="button-related-new-task">
          <Plus className="mr-2 h-4 w-4" />{t("tasks.new")}
        </Button>
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">{t("tasks.loading")}</p>}
      {isError && (
        <div className="space-y-2">
          <p className="text-sm text-destructive">{t("tasks.error")}</p>
          <Button type="button" variant="outline" onClick={() => refetch()}>{t("tasks.retry")}</Button>
        </div>
      )}
      {!isLoading && !isError && tasks.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("tasks.related_empty")}</p>
      )}
      {tasks.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="p-2">{t("tasks.column.task")}</th>
                <th className="p-2">{t("tasks.column.due")}</th>
                <th className="p-2">{t("tasks.column.status")}</th>
                <th className="p-2">{t("tasks.column.priority")}</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <tr key={task.id} className="border-b">
                  <td className="p-2">
                    <button type="button" className="text-left font-medium text-primary hover:underline" onClick={() => setSelected(task)}>
                      <ListTodo className="mr-1 inline h-4 w-4" aria-hidden="true" />
                      {task.name}
                    </button>
                  </td>
                  <td className="p-2">{formatTaskDeadline(task.dueDate, task.dueTime)}</td>
                  <td className="p-2">{taskStatusLabel(task.status, t)}</td>
                  <td className="p-2">{taskPriorityLabel(task.priority, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!isLoading && !isError && totalPages > 1 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {t("tasks.page", { current: page, total: totalPages, count: total })}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>
              {t("tasks.previous")}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)}>
              {t("tasks.next")}
            </Button>
          </div>
        </div>
      )}
      <TaskFormDialog
        open={creating}
        onOpenChange={setCreating}
        agentId={agentId}
        defaultClientId={clientId}
        defaultPropertyUuid={propertyUuid}
      />
      <TaskDetailDialog
        task={selected}
        agentId={agentId}
        agentName={agentName}
        onClose={() => setSelected(null)}
        onChange={(next) => setSelected(next)}
      />
    </div>
  );
}
