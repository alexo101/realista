import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  format,
  startOfWeek,
  endOfWeek,
  addWeeks,
  subWeeks,
  startOfDay,
  endOfDay,
  startOfMonth,
  endOfMonth,
  addMonths,
  subMonths,
  eachDayOfInterval,
  isSameMonth,
  isToday,
} from "date-fns";
import { enUS, es, fr, it } from "date-fns/locale";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChevronLeft, ChevronRight, ChevronDown, MapPin, Plus, Pencil, Trash2, User, List, LayoutGrid, ListTodo } from "lucide-react";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AgentEventForm } from "@/components/AgentEventForm";
import { TaskDetailDialog, TaskIndicators, invalidateAgentTaskViews, taskStatusLabel, type TaskRecord } from "@/components/tasks/TaskUi";
import { EventStatusBadge } from "@/components/EventStatusBadge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { type AgentEvent } from "@shared/schema";
import { CALENDAR_TYPE_FILTERS, PROPERTY_COMMUNICATION_FILTER, PROPERTY_COMMUNICATION_TYPES, TASK_EVENT_TYPE } from "@shared/calendar-events";
import { useLanguage } from "@/contexts/language-context";

interface AgentCalendarProps {
  agentId: number;
}

const MAX_VISIBLE_EVENTS = 3;

export function AgentCalendar({ agentId }: AgentCalendarProps) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [displayMode, setDisplayMode] = useState<"list" | "calendar">("list");
  const [viewMode, setViewMode] = useState<"today" | "week" | "all">("today");
  const [currentPage, setCurrentPage] = useState(1);
  const eventsPerPage = 20;
  const [showEventForm, setShowEventForm] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<AgentEvent | null>(null);
  const [defaultEventDate, setDefaultEventDate] = useState<string | undefined>();
  const [eventToDelete, setEventToDelete] = useState<AgentEvent | null>(null);
  const [selectedEventTypes, setSelectedEventTypes] = useState<string[]>([]);
  const [selectedTask, setSelectedTask] = useState<TaskRecord | null>(null);
  const [taskToDelete, setTaskToDelete] = useState<TaskRecord | null>(null);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { language, t } = useLanguage();
  const dateLocale = language === "en" ? enUS : language === "fr" ? fr : language === "it" ? it : es;
  const weekdayLabels = [
    t("calendar.week_mon"),
    t("calendar.week_tue"),
    t("calendar.week_wed"),
    t("calendar.week_thu"),
    t("calendar.week_fri"),
    t("calendar.week_sat"),
    t("calendar.week_sun"),
  ];

  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(currentDate);
  const calendarGridStart = startOfWeek(monthStart, { weekStartsOn: 1 });
  const calendarGridEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });

  // Calculate date range based on view mode / display mode
  const getDateRange = () => {
    if (displayMode === "calendar") {
      return {
        startDate: format(calendarGridStart, "yyyy-MM-dd"),
        endDate: format(calendarGridEnd, "yyyy-MM-dd"),
      };
    }
    if (viewMode === "today") {
      return {
        startDate: format(startOfDay(currentDate), "yyyy-MM-dd"),
        endDate: format(endOfDay(currentDate), "yyyy-MM-dd"),
      };
    }
    if (viewMode === "week") {
      return {
        startDate: format(startOfWeek(currentDate, { weekStartsOn: 1 }), "yyyy-MM-dd"),
        endDate: format(endOfWeek(currentDate, { weekStartsOn: 1 }), "yyyy-MM-dd"),
      };
    }
    return { startDate: null, endDate: null };
  };

  const { startDate, endDate } = getDateRange();
  const useAllEvents = displayMode === "list" && viewMode === "all";

  // Fetch agent events
  const { data: calendarResponse = { items: [], total: 0 }, isLoading } = useQuery<{
    items: Array<{ kind: "event"; event: AgentEvent } | { kind: "task"; task: TaskRecord }>;
    total: number;
  }>({
    queryKey: [
      "/api/agents",
      agentId,
      "calendar-items",
      displayMode,
      useAllEvents ? "all" : startDate,
      useAllEvents ? currentPage : endDate,
      selectedEventTypes,
    ],
    queryFn: async () => {
      const typeQuery = selectedEventTypes.length
        ? `&eventTypes=${encodeURIComponent(selectedEventTypes.join(","))}`
        : "";
      const url = useAllEvents
        ? `/api/agents/${agentId}/calendar-items?page=${currentPage}&limit=${eventsPerPage}${typeQuery}`
        : `/api/agents/${agentId}/calendar-items?startDate=${startDate}&endDate=${endDate}${typeQuery}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error("Failed to fetch calendar items");
      return response.json();
    },
  });

  const calendarItems = calendarResponse.items || [];
  const totalEvents = calendarResponse.total || 0;
  const totalPages = Math.ceil(totalEvents / eventsPerPage);

  // Fetch the agent's agency so event properties use the same complete
  // property source as the event form, including inactive and draft properties.
  const { data: agent } = useQuery<{ agencyId?: number | null; name?: string | null; surname?: string | null }>({
    queryKey: ["/api/agents", agentId],
    queryFn: async () => {
      const response = await fetch(`/api/agents/${agentId}`);
      if (!response.ok) throw new Error("Failed to fetch agent details");
      return response.json();
    },
  });

  // Fetch all agency properties to resolve event property UUIDs.
  const { data: properties = [] } = useQuery({
    queryKey: ["/api/agencies", agent?.agencyId, "properties"],
    enabled: !!agent?.agencyId,
    queryFn: async () => {
      const response = await fetch(`/api/agencies/${agent?.agencyId}/properties`);
      if (!response.ok) throw new Error("Failed to fetch agency properties");
      return response.json();
    },
  });

  // Fetch clients to get names
  const { data: clients = [] } = useQuery({
    queryKey: ["/api/agents", agentId, "clients"],
    queryFn: async () => {
      const response = await fetch(`/api/agents/${agentId}/clients`);
      if (!response.ok) throw new Error("Failed to fetch clients");
      return response.json();
    },
  });

  const eventsByDate = useMemo(() => {
    const map = new Map<string, Array<{ kind: "event"; event: AgentEvent } | { kind: "task"; task: TaskRecord }>>();
    for (const item of calendarItems) {
      const key = item.kind === "event" ? item.event.eventDate : item.task.dueDate;
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    map.forEach((list) => {
      list.sort((a, b) => {
        const aTime = a.kind === "event" ? a.event.eventTime : a.task.dueTime;
        const bTime = b.kind === "event" ? b.event.eventTime : b.task.dueTime;
        return aTime.localeCompare(bTime);
      });
    });
    return map;
  }, [calendarItems]);

  const calendarDays = useMemo(
    () => eachDayOfInterval({ start: calendarGridStart, end: calendarGridEnd }),
    [calendarGridStart, calendarGridEnd]
  );

  // Create event mutation
  const createEventMutation = useMutation({
    mutationFn: async (eventData: any) => {
      return await apiRequest("POST", "/api/agent-events", eventData);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === "/api/agents" &&
          query.queryKey[1] === agentId &&
          (query.queryKey[2] === "events" || query.queryKey[2] === "calendar-items"),
      });
      setShowEventForm(false);
      setDefaultEventDate(undefined);
      toast({
        title: t("calendar.success"),
        description: t("calendar.created"),
      });
    },
    onError: () => {
      toast({
        title: t("calendar.error"),
        description: t("calendar.create_error"),
        variant: "destructive",
      });
    },
  });

  // Update event mutation
  const updateEventMutation = useMutation({
    mutationFn: async ({ id, ...eventData }: any) => {
      return await apiRequest("PATCH", `/api/agent-events/${id}`, eventData);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === "/api/agents" &&
          query.queryKey[1] === agentId &&
          (query.queryKey[2] === "events" || query.queryKey[2] === "calendar-items"),
      });
      setSelectedEvent(null);
      setShowEventForm(false);
      setDefaultEventDate(undefined);
      toast({
        title: t("calendar.success"),
        description: t("calendar.updated"),
      });
    },
    onError: () => {
      toast({
        title: t("calendar.error"),
        description: t("calendar.update_error"),
        variant: "destructive",
      });
    },
  });

  // Delete event mutation
  const deleteEventMutation = useMutation({
    mutationFn: async (eventId: number) => {
      return await apiRequest("DELETE", `/api/agent-events/${eventId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === "/api/agents" &&
          query.queryKey[1] === agentId &&
          (query.queryKey[2] === "events" || query.queryKey[2] === "calendar-items"),
      });
      setEventToDelete(null);
      toast({
        title: t("calendar.success"),
        description: t("calendar.deleted"),
      });
    },
    onError: () => {
      toast({
        title: t("calendar.error"),
        description: t("calendar.delete_error"),
        variant: "destructive",
      });
    },
  });

  const deleteTaskMutation = useMutation({
    mutationFn: async (taskId: number) => apiRequest("DELETE", `/api/agent-tasks/${taskId}`),
    onSuccess: () => {
      invalidateAgentTaskViews(queryClient, agentId);
      setTaskToDelete(null);
      setSelectedTask(null);
      toast({ title: t("tasks.deleted") });
    },
    onError: (error: Error) => {
      toast({ title: t("tasks.delete_error"), description: error.message, variant: "destructive" });
    },
  });

  const agentName = `${agent?.name || ""} ${agent?.surname || ""}`.trim();

  const navigateDate = (direction: "prev" | "next") => {
    if (displayMode === "calendar") {
      setCurrentDate(direction === "next" ? addMonths(currentDate, 1) : subMonths(currentDate, 1));
      return;
    }
    if (viewMode === "today") {
      const newDate = new Date(currentDate);
      newDate.setDate(newDate.getDate() + (direction === "next" ? 1 : -1));
      setCurrentDate(newDate);
    } else if (viewMode === "week") {
      setCurrentDate(direction === "next" ? addWeeks(currentDate, 1) : subWeeks(currentDate, 1));
    }
  };

  const navigatePage = (direction: "prev" | "next") => {
    if (direction === "next" && currentPage < totalPages) {
      setCurrentPage(currentPage + 1);
    } else if (direction === "prev" && currentPage > 1) {
      setCurrentPage(currentPage - 1);
    }
  };

  const handleViewModeChange = (value: "today" | "week" | "all") => {
    setViewMode(value);
    if (value === "all") {
      setCurrentPage(1);
    }
  };

  const openNewEvent = (date?: string) => {
    setSelectedEvent(null);
    setDefaultEventDate(date);
    setShowEventForm(true);
  };

  const openEditEvent = (event: AgentEvent) => {
    setSelectedEvent(event);
    setDefaultEventDate(undefined);
    setShowEventForm(true);
  };

  const formatEventTime = (time: string) => {
    return format(new Date(`2000-01-01T${time}`), "HH:mm");
  };

  const getEventTypeColor = (eventType: string) => {
    switch (eventType) {
      case "Visita":
        return "bg-blue-100 text-blue-800";
      case "Llamada":
        return "bg-green-100 text-green-800";
      case "Seguimiento":
        return "bg-orange-100 text-orange-800";
      case TASK_EVENT_TYPE:
        return "bg-purple-100 text-purple-800";
      default:
        return "bg-gray-100 text-gray-800";
    }
  };

  const eventTypeFilterLabel = (eventType: string) => {
    if (eventType === "Visita") return t("calendar.visit");
    if (eventType === "Llamada") return t("calendar.call");
    if (eventType === "Seguimiento") return t("calendar.follow_up");
    if (eventType === TASK_EVENT_TYPE) return t("calendar.task");
    if (eventType === PROPERTY_COMMUNICATION_FILTER) return t("calendar.property_communications");
    return eventType;
  };

  const getEventTypeLabel = (eventType: string) => {
    if ((PROPERTY_COMMUNICATION_TYPES as readonly string[]).includes(eventType)) {
      return eventType;
    }
    return eventTypeFilterLabel(eventType);
  };

  const toggleEventType = (eventType: string, checked: boolean) => {
    setSelectedEventTypes((current) => {
      if (checked) return current.includes(eventType) ? current : [...current, eventType];
      return current.filter((value) => value !== eventType);
    });
    setCurrentPage(1);
  };

  const eventTypeFilter = (
    <div className="flex items-center">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
            data-testid="button-filter-event-types"
          >
            {t("calendar.filter.event_type")}
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          {CALENDAR_TYPE_FILTERS.map((eventType) => (
            <DropdownMenuCheckboxItem
              key={eventType}
              checked={selectedEventTypes.includes(eventType)}
              onCheckedChange={(checked) => toggleEventType(eventType, checked === true)}
              data-testid={`filter-event-type-${eventType}`}
            >
              {eventTypeFilterLabel(eventType)}
            </DropdownMenuCheckboxItem>
          ))}
          {selectedEventTypes.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setSelectedEventTypes([]);
                  setCurrentPage(1);
                }}
                data-testid="button-clear-event-type-filter"
              >
                {t("calendar.filter.clear")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const displayModeToggle = (
    <div className="flex items-center rounded-md border p-0.5" data-tour="calendario-view">
      <Button
        variant={displayMode === "calendar" ? "default" : "ghost"}
        size="icon"
        onClick={() => setDisplayMode("calendar")}
        className="h-8 w-8"
        aria-label={t("calendar.calendar_view_aria")}
        title={t("calendar.calendar_view")}
      >
        <LayoutGrid className="h-4 w-4" />
      </Button>
      <Button
        variant={displayMode === "list" ? "default" : "ghost"}
        size="icon"
        onClick={() => setDisplayMode("list")}
        className="h-8 w-8"
        aria-label={t("calendar.list_view_aria")}
        title={t("calendar.list_view")}
      >
        <List className="h-4 w-4" />
      </Button>
    </div>
  );

  return (
    <div className="space-y-4 md:space-y-6">
      {/* Header */}
      <div className="flex min-w-0 flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-2xl md:text-3xl font-bold">{t("calendar.title")}</h1>
          <p className="text-muted-foreground text-sm md:text-base">
            {t("calendar.subtitle")}
          </p>
        </div>
        <div className="hidden md:flex shrink-0 items-center gap-3">
          {displayModeToggle}
          <Button
            onClick={() => openNewEvent()}
            className="flex items-center gap-2"
            data-tour="calendario-new"
          >
            <Plus className="h-4 w-4" />
            {t("calendar.new_event")}
          </Button>
        </div>
      </div>

      {/* Mobile controls */}
      <div className="flex md:hidden flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          {displayModeToggle}
        </div>
        <Button
          onClick={() => openNewEvent()}
          className="w-full flex items-center justify-center gap-2"
        >
          <Plus className="h-4 w-4" />
          {t("calendar.new_event")}
        </Button>
      </div>

      {displayMode === "list" ? (
        <>
          {/* List view controls */}
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            {viewMode !== "all" ? (
              <div className="flex items-center gap-2 md:gap-4" data-tour="calendario-nav">
                <div className="flex items-center gap-1 md:gap-2">
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => navigateDate("prev")}>
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => navigateDate("next")}>
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
                <h2 className="text-sm md:text-xl font-semibold truncate">
                  {viewMode === "today"
                    ? format(currentDate, "dd/MM/yyyy", { locale: dateLocale })
                    : `${format(startOfWeek(currentDate, { weekStartsOn: 1 }), "dd MMM", { locale: dateLocale })} - ${format(endOfWeek(currentDate, { weekStartsOn: 1 }), "dd MMM", { locale: dateLocale })}`}
                </h2>
                <span className="hidden md:inline text-muted-foreground">
                  {viewMode === "today" && format(currentDate, "EEEE", { locale: dateLocale })}
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 md:gap-4">
                <h2 className="text-lg md:text-xl font-semibold">{t("calendar.all_events")}</h2>
                <div className="text-sm text-muted-foreground">
                  {t("calendar.events_total", { count: totalEvents })}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
              <Tabs value={viewMode} onValueChange={(value) => handleViewModeChange(value as "today" | "week" | "all")} data-tour="calendario-period">
              <TabsList className="h-8 w-full justify-start gap-0 rounded-full bg-transparent p-0 md:w-auto">
                  <TabsTrigger value="today" className="flex-1 rounded-full px-3 py-1 text-xs font-normal text-muted-foreground shadow-none data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none md:flex-none">{t("calendar.today")}</TabsTrigger>
                  <TabsTrigger value="week" className="flex-1 rounded-full px-3 py-1 text-xs font-normal text-muted-foreground shadow-none data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none md:flex-none">{t("calendar.week")}</TabsTrigger>
                  <TabsTrigger value="all" className="flex-1 rounded-full px-3 py-1 text-xs font-normal text-muted-foreground shadow-none data-[state=active]:bg-muted data-[state=active]:text-foreground data-[state=active]:shadow-none md:flex-none">{t("calendar.all")}</TabsTrigger>
                </TabsList>
              </Tabs>
              {eventTypeFilter}
            </div>
          </div>

          {/* Events Display */}
          <div className="space-y-4" data-tour="calendario-events">
            {/* Mobile Card View */}
            <div className="md:hidden space-y-4">
              {calendarItems.length === 0 ? (
                <Card>
                  <CardContent className="py-8 text-center text-muted-foreground">
                    {t("calendar.no_events")}
                  </CardContent>
                </Card>
              ) : (
                calendarItems.map((item) => {
                  if (item.kind === "task") {
                    const task = item.task;
                    const property = properties.find((p: any) => p.uuid === task.propertyUuid);
                    const client = clients.find((c: any) => c.id === task.clientId);
                    return (
                      <Card key={`task-${task.id}`}>
                        <CardContent className="p-4">
                          <div className="mb-3 flex items-start justify-between gap-2">
                            <div>
                              <div className="text-lg font-semibold">
                                {format(new Date(`${task.dueDate}T00:00:00`), "dd/MM/yyyy")}
                              </div>
                              <div className="text-sm text-muted-foreground">{task.dueTime}</div>
                            </div>
                            <Badge variant="outline">
                              {taskStatusLabel(task.status, t)}
                            </Badge>
                          </div>
                          <div className="mb-3">
                            <Badge className={getEventTypeColor(TASK_EVENT_TYPE)}>
                              <ListTodo className="mr-1 h-3 w-3" aria-hidden="true" />
                              {t("calendar.task")}
                            </Badge>
                            <div className="mt-1 font-medium">{task.name}</div>
                          </div>
                          <TaskIndicators task={task} />
                          <div className="mb-2 mt-2 flex items-start gap-2 text-sm">
                            <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
                            <span className={property ? "" : "text-muted-foreground"}>
                              {property?.address || t("calendar.no_property")}
                            </span>
                          </div>
                          <div className="mb-3 flex items-center gap-2 text-sm">
                            <User className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                            <span className={client ? "" : "text-muted-foreground"}>
                              {client ? `${client.name} ${client.surname || ""}` : t("calendar.no_contact")}
                            </span>
                          </div>
                          <div className="mt-3 flex justify-end gap-2 border-t pt-2">
                            <Button size="icon" variant="ghost" className="h-8 w-8 text-blue-600 hover:bg-blue-50 hover:text-blue-800" onClick={() => setSelectedTask(task)} title={t("tasks.edit")} aria-label={t("tasks.edit")}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8 text-red-600 hover:bg-red-50 hover:text-red-800" onClick={() => setTaskToDelete(task)} title={t("tasks.delete")} aria-label={t("tasks.delete")}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  }
                  const event = item.event;
                  const property = properties.find((p: any) => p.uuid === event.propertyUuid);
                  const client = clients.find((c: any) => c.id === event.clientId);
                  return (
                    <Card key={`event-${event.id}`}>
                      <CardContent className="p-4">
                        <div className="flex items-start justify-between mb-3">
                          <div>
                            <div className="font-semibold text-lg">
                              {format(new Date(event.eventDate), "dd/MM/yyyy")}
                            </div>
                            <div className="text-muted-foreground">
                              {formatEventTime(event.eventTime)}
                            </div>
                          </div>
                          <EventStatusBadge
                            status={event.status}
                            eventDate={event.eventDate}
                            eventTime={event.eventTime}
                          />
                        </div>

                        <div className="mb-3">
                          <Badge className={getEventTypeColor(event.eventType)}>
                              {getEventTypeLabel(event.eventType)}
                          </Badge>
                        </div>

                        {property && (
                          <div className="flex items-start gap-2 mb-2 text-sm">
                            <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                            <span>{property.address}</span>
                          </div>
                        )}

                        {client && (
                          <div className="flex items-center gap-2 mb-3 text-sm">
                            <User className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                            <span>{client.name} {client.surname || ""}</span>
                          </div>
                        )}

                        <div className="flex justify-end gap-2 pt-2 border-t">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-blue-600 hover:text-blue-800 hover:bg-blue-50"
                            onClick={() => openEditEvent(event)}
                            title={t("calendar.edit")}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-red-600 hover:text-red-800 hover:bg-red-50"
                            onClick={() => setEventToDelete(event)}
                            title={t("calendar.delete")}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })
              )}

              {viewMode === "all" && totalPages > 1 && (
                <div className="flex items-center justify-between py-2">
                  <div className="text-sm text-muted-foreground">
                    {currentPage}/{totalPages}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => navigatePage("prev")}
                      disabled={currentPage === 1}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => navigatePage("next")}
                      disabled={currentPage === totalPages}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Desktop Table View */}
            <Card className="hidden md:block">
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b">
                        <th className="text-left p-2">{t("calendar.date")} {t("calendar.time").toLowerCase()}</th>
                        <th className="text-left p-2">{t("calendar.type")}</th>
                        <th className="text-left p-2">{t("calendar.property")}</th>
                        <th className="text-left p-2">{t("calendar.contact")}</th>
                        <th className="text-left p-2">{t("calendar.status")}</th>
                        <th className="text-left p-2">{t("calendar.actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {calendarItems.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="p-8 text-center text-muted-foreground">
                            {t("calendar.no_events")}
                          </td>
                        </tr>
                      ) : (
                        calendarItems.map((item) => {
                          if (item.kind === "task") {
                            const task = item.task;
                            const property = properties.find((p: any) => p.uuid === task.propertyUuid);
                            const client = clients.find((c: any) => c.id === task.clientId);
                            return (
                              <tr key={`task-${task.id}`} className="border-b hover:bg-gray-50">
                                <td className="p-2">
                                  <div className="flex flex-col">
                                    <span className="font-medium">
                                      {format(new Date(`${task.dueDate}T00:00:00`), "dd/MM/yyyy")}
                                    </span>
                                    <span className="text-sm text-muted-foreground">{task.dueTime}</span>
                                  </div>
                                </td>
                                <td className="p-2">
                                  <Badge className={getEventTypeColor(TASK_EVENT_TYPE)}>
                                    <ListTodo className="mr-1 h-3 w-3" aria-hidden="true" />
                                    {t("calendar.task")}
                                  </Badge>
                                  <div className="mt-1 text-sm font-medium">{task.name}</div>
                                </td>
                                <td className="p-2">
                                  {property ? (
                                    <span className="text-sm">{property.address}</span>
                                  ) : (
                                    <span className="text-sm text-muted-foreground">{t("calendar.no_property")}</span>
                                  )}
                                </td>
                                <td className="p-2">
                                  {client ? (
                                    <span className="text-sm">{`${client.name || ""} ${client.surname || ""}`.trim()}</span>
                                  ) : (
                                    <span className="text-sm text-muted-foreground">{t("calendar.no_contact")}</span>
                                  )}
                                </td>
                                <td className="p-2">
                                  <Badge variant="outline">{taskStatusLabel(task.status, t)}</Badge>
                                  <TaskIndicators task={task} />
                                </td>
                                <td className="p-2">
                                  <div className="flex gap-2">
                                    <Button size="icon" variant="ghost" className="h-8 w-8 text-blue-600 hover:bg-blue-50 hover:text-blue-800" onClick={() => setSelectedTask(task)} title={t("tasks.edit")} aria-label={t("tasks.edit")}>
                                      <Pencil className="h-4 w-4" />
                                    </Button>
                                    <Button size="icon" variant="ghost" className="h-8 w-8 text-red-600 hover:bg-red-50 hover:text-red-800" onClick={() => setTaskToDelete(task)} title={t("tasks.delete")} aria-label={t("tasks.delete")}>
                                      <Trash2 className="h-4 w-4" />
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            );
                          }
                          const event = item.event;
                          const property = properties.find((p: any) => p.uuid === event.propertyUuid);
                          const client = clients.find((c: any) => c.id === event.clientId);
                          return (
                            <tr key={`event-${event.id}`} className="border-b hover:bg-gray-50">
                              <td className="p-2">
                                <div className="flex flex-col">
                                  <span className="font-medium">
                                    {format(new Date(event.eventDate), "dd/MM/yyyy")}
                                  </span>
                                  <span className="text-sm text-muted-foreground">
                                    {formatEventTime(event.eventTime)}
                                  </span>
                                </div>
                              </td>
                              <td className="p-2">
                                <Badge className={getEventTypeColor(event.eventType)}>
                                  {getEventTypeLabel(event.eventType)}
                                </Badge>
                              </td>
                              <td className="p-2">
                                {property ? (
                                  <span className="text-sm">{property.address}</span>
                                ) : (
                                  <span className="text-sm text-muted-foreground">{t("calendar.no_property")}</span>
                                )}
                              </td>
                              <td className="p-2">
                                {client ? (
                                  <span className="text-sm">
                                    {client.name} {client.surname || ""}
                                  </span>
                                ) : (
                                  <span className="text-sm text-muted-foreground">{t("calendar.no_contact")}</span>
                                )}
                              </td>
                              <td className="p-2">
                                <EventStatusBadge
                                  status={event.status}
                                  eventDate={event.eventDate}
                                  eventTime={event.eventTime}
                                />
                              </td>
                              <td className="p-2">
                                <div className="flex gap-2">
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8 text-blue-600 hover:text-blue-800 hover:bg-blue-50"
                                    onClick={() => openEditEvent(event)}
                                    title={t("calendar.edit")}
                                  >
                                    <Pencil className="h-4 w-4" />
                                  </Button>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8 text-red-600 hover:text-red-800 hover:bg-red-50"
                                    onClick={() => setEventToDelete(event)}
                                    title={t("calendar.delete")}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {viewMode === "all" && totalPages > 1 && (
                  <div className="flex items-center justify-between p-4 border-t">
                    <div className="text-sm text-muted-foreground">
                      {t("calendar.page", { current: currentPage, total: totalPages, count: totalEvents })}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigatePage("prev")}
                        disabled={currentPage === 1}
                      >
                        <ChevronLeft className="h-4 w-4" />
                        {t("calendar.previous")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigatePage("next")}
                        disabled={currentPage === totalPages}
                      >
                        {t("calendar.next")}
                        <ChevronRight className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : (
        <>
          {/* Month navigation */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 md:gap-4">
              <div className="flex items-center gap-1 md:gap-2">
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => navigateDate("prev")}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => navigateDate("next")}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <h2 className="text-sm md:text-xl font-semibold capitalize">
                {format(currentDate, "MMMM yyyy", { locale: dateLocale })}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => setCurrentDate(new Date())}
              >
                {t("calendar.today")}
              </Button>
            </div>
            {eventTypeFilter}
          </div>

          {/* Month grid */}
          <Card>
            <CardContent className="p-2 md:p-4">
              {isLoading ? (
                <div className="py-12 text-center text-muted-foreground">{t("calendar.loading")}</div>
              ) : (
                <div className="grid grid-cols-7 gap-px rounded-md border bg-border overflow-hidden">
                  {weekdayLabels.map((label) => (
                    <div
                      key={label}
                      className="bg-muted/50 px-1 py-2 text-center text-xs font-medium text-muted-foreground md:text-sm"
                    >
                      {label}
                    </div>
                  ))}
                  {calendarDays.map((day) => {
                    const dateKey = format(day, "yyyy-MM-dd");
                    const dayEvents = eventsByDate.get(dateKey) ?? [];
                    const visibleEvents = dayEvents.slice(0, MAX_VISIBLE_EVENTS);
                    const hiddenCount = dayEvents.length - visibleEvents.length;
                    const inCurrentMonth = isSameMonth(day, currentDate);

                    return (
                      <div
                        key={dateKey}
                        role="button"
                        tabIndex={0}
                        onClick={() => openNewEvent(dateKey)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            openNewEvent(dateKey);
                          }
                        }}
                        className={cn(
                          "min-h-[72px] md:min-h-[110px] bg-background p-1 md:p-1.5 text-left align-top transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset cursor-pointer",
                          !inCurrentMonth && "bg-muted/30 text-muted-foreground"
                        )}
                      >
                        <div className="mb-1 flex items-center justify-between">
                          <span
                            className={cn(
                              "inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium md:text-sm",
                              isToday(day) && "bg-primary text-primary-foreground",
                              !inCurrentMonth && "opacity-50"
                            )}
                          >
                            {format(day, "d")}
                          </span>
                          {dayEvents.length > 0 && (
                            <span className="md:hidden text-[10px] text-muted-foreground">
                              {dayEvents.length}
                            </span>
                          )}
                        </div>

                        <div className="hidden md:flex flex-col gap-0.5">
                          {visibleEvents.map((item) => item.kind === "task" ? (
                            <button
                              key={`task-${item.task.id}`}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedTask(item.task);
                              }}
                              className="flex w-full items-center gap-1 truncate rounded border border-dashed px-1 py-0.5 text-left text-[10px] leading-tight font-medium hover:bg-accent"
                              title={`${item.task.dueTime} · ${t("tasks.title")} · ${item.task.name}`}
                            >
                              <ListTodo className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span className="truncate">{item.task.dueTime} {item.task.name}</span>
                            </button>
                          ) : (
                            <button
                              key={`event-${item.event.id}`}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditEvent(item.event);
                              }}
                              className={cn(
                                "block w-full truncate rounded px-1 py-0.5 text-left text-[10px] leading-tight font-medium cursor-pointer hover:opacity-80",
                                getEventTypeColor(item.event.eventType)
                              )}
                              title={`${formatEventTime(item.event.eventTime)} · ${getEventTypeLabel(item.event.eventType)}`}
                            >
                              {formatEventTime(item.event.eventTime)} {getEventTypeLabel(item.event.eventType)}
                            </button>
                          ))}
                          {hiddenCount > 0 && (
                            <span className="px-1 text-[10px] text-muted-foreground">
                              {t("calendar.more_events", { count: hiddenCount })}
                            </span>
                          )}
                        </div>

                        {/* Mobile: colored dots for event types */}
                        <div className="md:hidden flex flex-wrap gap-0.5 mt-0.5">
                          {dayEvents.slice(0, 4).map((item) => (
                            <span
                              key={item.kind === "task" ? `task-${item.task.id}` : `event-${item.event.id}`}
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                item.kind === "task" && "bg-foreground",
                                item.kind === "event" && item.event.eventType === "Visita" && "bg-blue-500",
                                item.kind === "event" && item.event.eventType === "Llamada" && "bg-green-500",
                                item.kind === "event" && item.event.eventType === "Seguimiento" && "bg-orange-500",
                                item.kind === "event" && item.event.eventType === TASK_EVENT_TYPE && "bg-purple-500",
                                item.kind === "event" && item.event.eventType !== "Visita" && item.event.eventType !== "Llamada" && item.event.eventType !== "Seguimiento" && item.event.eventType !== TASK_EVENT_TYPE && "bg-gray-400"
                              )}
                              aria-label={item.kind === "task" ? t("tasks.title") : getEventTypeLabel(item.event.eventType)}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-blue-100 border border-blue-300" />
                  {t("calendar.visit")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-green-100 border border-green-300" />
                  {t("calendar.call")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-orange-100 border border-orange-300" />
                  {t("calendar.follow_up")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-purple-100 border border-purple-300" />
                  {t("calendar.task")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ListTodo className="h-3 w-3" aria-hidden="true" />
                  {t("tasks.title")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-gray-100 border border-gray-300" />
                  {t("calendar.property_communications")}
                </span>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {/* Event Form Dialog */}
      <Dialog
        open={showEventForm}
        onOpenChange={(open) => {
          setShowEventForm(open);
          if (!open) {
            setSelectedEvent(null);
            setDefaultEventDate(undefined);
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader className="pb-4">
            <DialogTitle className="text-lg font-semibold">
              {selectedEvent ? t("calendar.edit_event") : t("calendar.schedule_event")}
            </DialogTitle>
          </DialogHeader>
          <AgentEventForm
            agentId={agentId}
            event={selectedEvent}
            defaultDate={selectedEvent ? undefined : defaultEventDate}
            onSubmit={(eventData) => {
              if (selectedEvent) {
                updateEventMutation.mutate({ id: selectedEvent.id, ...eventData });
              } else {
                createEventMutation.mutate({ agentId, ...eventData });
              }
            }}
            onCancel={() => {
              setShowEventForm(false);
              setSelectedEvent(null);
              setDefaultEventDate(undefined);
            }}
            isLoading={createEventMutation.isPending || updateEventMutation.isPending}
          />
        </DialogContent>
      </Dialog>

      <TaskDetailDialog
        task={selectedTask}
        agentId={agentId}
        agentName={agentName}
        onClose={() => setSelectedTask(null)}
        onChange={(next) => setSelectedTask(next)}
      />
      <AlertDialog open={!!taskToDelete} onOpenChange={() => setTaskToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("tasks.confirm_delete")}</AlertDialogTitle>
            <AlertDialogDescription>
              {taskToDelete?.name}
              <br />
              {t("tasks.confirm_delete_description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("tasks.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => taskToDelete && deleteTaskMutation.mutate(taskToDelete.id)}
              className="bg-red-600 hover:bg-red-700"
            >
              {t("tasks.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Event Confirmation Dialog */}
      <AlertDialog open={!!eventToDelete} onOpenChange={() => setEventToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("calendar.confirm_delete")}</AlertDialogTitle>
            <AlertDialogDescription>
              {eventToDelete && (
                <>
                  {t("calendar.confirm_delete_description")}
                  <br />
                  <strong>{t("calendar.date")}</strong> {format(new Date(eventToDelete.eventDate), "dd/MM/yyyy", { locale: dateLocale })}
                  <br />
                  <strong>{t("calendar.time")}</strong> {formatEventTime(eventToDelete.eventTime)}
                  <br />
                  <strong>{t("calendar.type_label")}</strong> {getEventTypeLabel(eventToDelete.eventType)}
                  <br />
                  {t("calendar.irreversible")}
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("calendar.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (eventToDelete) {
                  deleteEventMutation.mutate(eventToDelete.id);
                  setEventToDelete(null);
                }
              }}
              className="bg-red-600 hover:bg-red-700"
            >
              {t("calendar.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
