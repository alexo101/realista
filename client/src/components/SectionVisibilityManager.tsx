import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Briefcase,
  Building2,
  Calendar,
  CalendarDays,
  Clock,
  Eye,
  ListTodo,
  MessageSquare,
  Star,
  UserCircle,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useLanguage } from "@/contexts/language-context";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  SECTION_KEYS,
  withSectionDefaults,
  type SectionKey,
  type StoredSectionVisibility,
} from "@shared/section-visibility";

type AgentRow = {
  id: number;
  name: string | null;
  surname: string | null;
  email: string;
  role: string | null;
  sectionVisibility: StoredSectionVisibility;
};

type Overview = {
  agencies: Array<{
    id: number;
    agencyName: string;
    city: string | null;
    sectionVisibility: StoredSectionVisibility;
    agents: AgentRow[];
  }>;
  independentAgents: AgentRow[];
};

type Target = { type: "agency" | "agent"; id: number };

const SECTION_ICONS: Record<SectionKey, LucideIcon> = {
  calendar: Calendar,
  tasks: ListTodo,
  clients: UserCircle,
  clientSharing: Users,
  messages: MessageSquare,
  propertyManager: Building2,
  services: Briefcase,
  reviews: Star,
  workdayControl: Clock,
  absenceControl: CalendarDays,
};

function applyPatch(data: Overview, target: Target, patch: StoredSectionVisibility): Overview {
  const patchAgent = (agent: AgentRow) =>
    target.type === "agent" && agent.id === target.id
      ? { ...agent, sectionVisibility: { ...agent.sectionVisibility, ...patch } }
      : agent;
  return {
    agencies: data.agencies.map((agency) => ({
      ...agency,
      sectionVisibility:
        target.type === "agency" && agency.id === target.id
          ? { ...agency.sectionVisibility, ...patch }
          : agency.sectionVisibility,
      agents: agency.agents.map(patchAgent),
    })),
    independentAgents: data.independentAgents.map(patchAgent),
  };
}

function allSectionsPatch(value: boolean): StoredSectionVisibility {
  return Object.fromEntries(SECTION_KEYS.map((key) => [key, value]));
}

function agentDisplayName(agent: AgentRow) {
  return `${agent.name || ""} ${agent.surname || ""}`.trim() || agent.email;
}

export function SectionVisibilityManager() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"agencies" | "independentAgents">("agencies");
  const [searches, setSearches] = useState({ agencies: "", independentAgents: "" });
  const search = searches[tab];
  const [debouncedSearch, setDebouncedSearch] = useState({ tab, value: "" });

  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedSearch({ tab, value: search.trim() }), 300);
    return () => clearTimeout(timeout);
  }, [search, tab]);

  const ready = !!search.trim() && debouncedSearch.tab === tab && debouncedSearch.value === search.trim();
  const queryKey = ["/api/super-admin/section-visibility", tab, debouncedSearch.value];

  const overviewQuery = useQuery<Overview>({
    queryKey,
    enabled: ready,
    queryFn: () => apiRequest("GET", `/api/super-admin/section-visibility?${new URLSearchParams({
      query: debouncedSearch.value,
      type: tab,
    })}`),
    staleTime: 0,
  });

  const mutation = useMutation({
    mutationFn: ({ target, patch }: { target: Target; patch: StoredSectionVisibility }) =>
      apiRequest(
        "PATCH",
        target.type === "agency"
          ? `/api/super-admin/agencies/${target.id}/section-visibility`
          : `/api/super-admin/agents/${target.id}/section-visibility`,
        patch,
      ),
    onMutate: async ({ target, patch }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Overview>(queryKey);
      if (previous) {
        queryClient.setQueryData<Overview>(queryKey, applyPatch(previous, target, patch));
      }
      return { previous, queryKey };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(context.queryKey, context.previous);
      toast({
        title: t("superAdmin.toasts.error"),
        description: t("superAdmin.visibility.saveFailed"),
        variant: "destructive",
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/super-admin/section-visibility"] }),
  });

  const update = (target: Target, patch: StoredSectionVisibility) => mutation.mutate({ target, patch });

  const sectionLabel = (key: SectionKey) => t(`superAdmin.visibility.sections.${key}`);

  const header = (
    <TableHeader>
      <TableRow>
        <TableHead className="min-w-[220px]">{t("superAdmin.visibility.nameColumn")}</TableHead>
        {SECTION_KEYS.map((key) => {
          const Icon = SECTION_ICONS[key];
          return (
            <TableHead key={key} className="w-24 text-center align-bottom">
              <div className="flex flex-col items-center gap-1 py-2 text-xs leading-tight">
                <Icon className="h-4 w-4" />
                <span>{sectionLabel(key)}</span>
              </div>
            </TableHead>
          );
        })}
        <TableHead className="w-36 text-right">{t("superAdmin.table.actions")}</TableHead>
      </TableRow>
    </TableHeader>
  );

  const renderRow = ({
    target,
    label,
    sublabel,
    stored,
    parentStored,
    emphasized,
    badge,
  }: {
    target: Target;
    label: string;
    sublabel?: string | null;
    stored: StoredSectionVisibility;
    parentStored?: StoredSectionVisibility;
    emphasized?: boolean;
    badge?: string;
  }) => {
    const own = withSectionDefaults(stored);
    const parent = parentStored ? withSectionDefaults(parentStored) : null;
    return (
      <TableRow
        key={`${target.type}-${target.id}`}
        className={emphasized ? "bg-slate-50" : undefined}
        data-testid={`visibility-row-${target.type}-${target.id}`}
      >
        <TableCell>
          <div className="flex items-center gap-2">
            <span className={emphasized ? "font-semibold" : "font-medium"}>{label}</span>
            {badge && <Badge variant="secondary">{badge}</Badge>}
          </div>
          {sublabel && <p className="text-xs text-muted-foreground">{sublabel}</p>}
        </TableCell>
        {SECTION_KEYS.map((key) => {
          const blockedByAgency = parent ? !parent[key] : false;
          const control = (
            <Switch
              checked={own[key] && !blockedByAgency}
              disabled={blockedByAgency || mutation.isPending}
              onCheckedChange={(checked) => update(target, { [key]: checked })}
              aria-label={`${label}: ${sectionLabel(key)}`}
              data-testid={`switch-${target.type}-${target.id}-${key}`}
            />
          );
          return (
            <TableCell key={key} className="text-center">
              {blockedByAgency ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">{control}</span>
                  </TooltipTrigger>
                  <TooltipContent>{t("superAdmin.visibility.overriddenByAgency")}</TooltipContent>
                </Tooltip>
              ) : (
                control
              )}
            </TableCell>
          );
        })}
        <TableCell className="text-right">
          <div className="flex justify-end gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
               disabled={mutation.isPending}
              onClick={() => update(target, allSectionsPatch(true))}
              data-testid={`button-all-on-${target.type}-${target.id}`}
            >
              {t("superAdmin.visibility.allOn")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
               disabled={mutation.isPending}
              onClick={() => update(target, allSectionsPatch(false))}
              data-testid={`button-all-off-${target.type}-${target.id}`}
            >
              {t("superAdmin.visibility.allOff")}
            </Button>
          </div>
        </TableCell>
      </TableRow>
    );
  };

  const data = ready ? overviewQuery.data : undefined;

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Eye className="h-5 w-5" />
              {t("superAdmin.visibility.title")}
            </CardTitle>
            <p className="text-sm text-muted-foreground">{t("superAdmin.visibility.description")}</p>
          </CardHeader>
          <CardContent className="space-y-4">
            <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
              <TabsList>
                <TabsTrigger value="agencies" data-testid="visibility-tab-agencies">{t("superAdmin.search.agencies")}</TabsTrigger>
                <TabsTrigger value="independentAgents" data-testid="visibility-tab-independent-agents">{t("superAdmin.visibility.independentAgents")}</TabsTrigger>
              </TabsList>
            </Tabs>
            <Input
              placeholder={t(tab === "agencies" ? "superAdmin.visibility.searchAgencies" : "superAdmin.visibility.searchIndependentAgents")}
              aria-label={t(tab === "agencies" ? "superAdmin.visibility.searchAgencies" : "superAdmin.visibility.searchIndependentAgents")}
              value={search}
              onChange={(event) => setSearches((current) => ({ ...current, [tab]: event.target.value }))}
              data-testid="input-visibility-search"
            />

            {!search.trim() && <p className="text-sm text-muted-foreground">{t("superAdmin.visibility.searchPrompt")}</p>}
            {search.trim() && (!ready || overviewQuery.isLoading) && <p className="text-sm text-muted-foreground">{t("superAdmin.loading")}</p>}
            {ready && overviewQuery.isError && <p className="text-sm text-destructive">{t("superAdmin.error")}</p>}

            {tab === "agencies" && data && data.agencies.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("superAdmin.empty")}</p>
            )}

            {tab === "agencies" && data && data.agencies.length > 0 && (
              <Accordion type="multiple" className="rounded-md border">
                {data.agencies.map((agency) => {
                  const settings = withSectionDefaults(agency.sectionVisibility);
                  const onCount = SECTION_KEYS.filter((key) => settings[key]).length;
                  return (
                    <AccordionItem key={agency.id} value={`agency-${agency.id}`} className="px-4 last:border-b-0">
                      <AccordionTrigger className="hover:no-underline" data-testid={`accordion-agency-${agency.id}`}>
                        <div className="flex flex-1 flex-wrap items-center gap-3 pr-4 text-left">
                          <span className="font-semibold">{agency.agencyName}</span>
                          {agency.city && <span className="text-sm text-muted-foreground">{agency.city}</span>}
                          <Badge variant={onCount === SECTION_KEYS.length ? "outline" : "secondary"}>
                            {t("superAdmin.visibility.countOn", { on: onCount, total: SECTION_KEYS.length })}
                          </Badge>
                          <span className="text-xs text-muted-foreground">
                            {t("superAdmin.visibility.agentCount", { count: agency.agents.length })}
                          </span>
                        </div>
                      </AccordionTrigger>
                      <AccordionContent>
                        <div className="overflow-x-auto">
                          <Table>
                            {header}
                            <TableBody>
                              {renderRow({
                                target: { type: "agency", id: agency.id },
                                label: t("superAdmin.visibility.agencyRow"),
                                sublabel: t("superAdmin.visibility.agencyRowHint"),
                                stored: agency.sectionVisibility,
                                emphasized: true,
                              })}
                              {agency.agents.map((agent) =>
                                renderRow({
                                  target: { type: "agent", id: agent.id },
                                  label: agentDisplayName(agent),
                                  sublabel: agent.email,
                                  stored: agent.sectionVisibility,
                                  parentStored: agency.sectionVisibility,
                                  badge: agent.role === "admin" ? t("superAdmin.visibility.adminBadge") : undefined,
                                }),
                              )}
                            </TableBody>
                          </Table>
                          {agency.agents.length === 0 && (
                            <p className="py-3 text-sm text-muted-foreground">{t("superAdmin.visibility.noAgents")}</p>
                          )}
                        </div>
                      </AccordionContent>
                    </AccordionItem>
                  );
                })}
              </Accordion>
            )}
            {tab === "independentAgents" && data && (data.independentAgents.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("superAdmin.empty")}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  {header}
                  <TableBody>
                    {data.independentAgents.map((agent) =>
                      renderRow({
                        target: { type: "agent", id: agent.id },
                        label: agentDisplayName(agent),
                        sublabel: agent.email,
                        stored: agent.sectionVisibility,
                      }),
                    )}
                  </TableBody>
                </Table>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </TooltipProvider>
  );
}
