import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useUser } from "@/contexts/user-context";
import { useLanguage } from "@/contexts/language-context";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Loader2, ShieldCheck, Users, Home, Search, Plus, Info } from "lucide-react";
import { SectionVisibilityManager } from "@/components/SectionVisibilityManager";
import { moderationCopy } from "@/components/PropertyModerationNotice";
import { pendingFraudReports } from "@shared/fraud-report-review";
import { ActionHistory, UserAccessActions, type AccessUser } from "@/components/SuperAdminAccessTools";
import { ArchiveAgencyAction } from "@/components/ArchiveAgencyAction";
import { ClaimReviewQueue } from "@/components/ClaimReviewQueue";

type DashboardStats = {
  totalUsers: number;
  totalAgents: number;
  totalClients: number;
  totalAgencies: number;
  totalListings: number;
  pendingListings: number;
  flaggedListings: number;
};

type SuperAdminUser = AccessUser & {
  lastLoginAt: string | null;
};

type UsersResponse = {
  items: SuperAdminUser[];
  total: number;
};

type Listing = {
  uuid: string;
  title: string;
  moderationStatus: string;
  moderationRevision: string | null;
  moderationFlaggedItems: string[] | null;
  description: string;
  imageUrls: string[] | null;
  operationType: string;
  city: string | null;
  agencyName?: string | null;
  agentName?: string | null;
  fraudCount: number;
  fraudReviewedCount: number;
  createdAt: string;
};

type ModerationQueueResponse = {
  items: Listing[];
  total: number;
  page: number;
  pageSize: number;
};

type SearchResponse = {
  users: Array<{ id: number; name: string | null; email: string; role: string; status: string; kind: "agent" | "client" }>;
  listings: Array<{ uuid: string; title: string; moderationStatus: string; city: string | null; agencyName: string | null; agentName: string | null }>;
  agencies: Array<{ id: number; agencyName: string; city: string | null }>;
};

type AgenciesResponse = {
  items: Array<{
    id: number;
    agencyName: string;
    city: string | null;
    adminEmail: string | null;
    agentCount: number;
    activeProperties: number;
  }>;
  total: number;
};

const ROLE_TRANSLATION_KEYS: Record<string, string> = {
  super_admin: "superAdmin.roles.superAdmin",
  network_admin: "superAdmin.roles.networkAdmin",
  agency_admin: "superAdmin.roles.agencyAdmin",
  agency_member: "superAdmin.roles.agencyMember",
  agent: "superAdmin.roles.agent",
  independent: "superAdmin.roles.independent",
  client: "superAdmin.roles.client",
};

const STATUS_TRANSLATION_KEYS: Record<string, string> = {
  active: "superAdmin.status.active",
  inactive: "superAdmin.status.inactive",
};

const BUSINESS_TYPE_TRANSLATION_KEYS: Record<string, string> = {
  real_estate_agency_and_management: "superAdmin.provisioning.businessTypeAgency",
  property_developer_and_building_contractor: "superAdmin.provisioning.businessTypeDeveloper",
  social_landlord: "superAdmin.provisioning.businessTypeLandlord",
};

const ROLE_GUIDE = [
  ["superAdmin.roles.superAdmin", "superAdmin.roleGuide.superAdmin"],
  ["superAdmin.roles.networkAdmin", "superAdmin.roleGuide.networkAdmin"],
  ["superAdmin.roles.agencyAdmin", "superAdmin.roleGuide.agencyAdmin"],
  ["superAdmin.roles.agencyMember", "superAdmin.roleGuide.agencyMember"],
  ["superAdmin.roles.agent", "superAdmin.roleGuide.agent"],
  ["superAdmin.roles.client", "superAdmin.roleGuide.client"],
] as const;

function translateKnownValue(
  t: (key: string, options?: Record<string, string | number>) => string,
  values: Record<string, string>,
  value: string,
) {
  const key = values[value] || values[value.toLowerCase()];
  return key ? t(key) : value;
}

function QueryState({
  isLoading,
  isError,
  t,
}: {
  isLoading: boolean;
  isError: boolean;
  t: (key: string, options?: Record<string, string | number>) => string;
}) {
  if (isLoading) {
    return <p className="text-sm text-muted-foreground">{t("superAdmin.loading")}</p>;
  }
  if (isError) {
    return <p className="text-sm text-destructive">{t("superAdmin.error")}</p>;
  }
  return null;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message);
  }
  return response.json();
}

export default function SuperAdminPage() {
  const { user, isLoading } = useUser();
  const { language, t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();

  const [activeTab, setActiveTab] = useState("overview");
  const [usersQuery, setUsersQuery] = useState("");
  const [usersRoleFilter, setUsersRoleFilter] = useState("all");
  const [usersStatusFilter, setUsersStatusFilter] = useState("all");
  const [moderationSearch, setModerationSearch] = useState("");
  const [moderationFilter, setModerationFilter] = useState("all");
  const [moderationPage, setModerationPage] = useState(1);
  const [reviewing, setReviewing] = useState<Listing | null>(null);
  const [reviewReason, setReviewReason] = useState("");
  const copy = moderationCopy[language];
  const [agenciesQuery, setAgenciesQuery] = useState("");
  const [globalSearchQuery, setGlobalSearchQuery] = useState("");
  const [globalSearchEntity, setGlobalSearchEntity] = useState("all");
  const [provisionKind, setProvisionKind] = useState<"agency" | "agent" | "network">("agency");
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [provisionForm, setProvisionForm] = useState({
    email: "",
    name: "",
    surname: "",
    agencyName: "",
    networkName: "",
    city: "Barcelona",
    language: "es",
    businessType: "",
  });
  const [lastProvisioned, setLastProvisioned] = useState<{ agentId: number; language: string; emailSent: boolean } | null>(null);

  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      navigate("/iniciar-sesion");
      return;
    }
    if (user.agentType !== "super_admin") {
      toast({
        title: t("superAdmin.accessDeniedTitle"),
        description: t("superAdmin.accessDeniedDescription"),
        variant: "destructive",
      });
      navigate("/");
    }
  }, [user, isLoading, navigate, t, toast]);

  const dashboardQuery = useQuery<DashboardStats>({
    queryKey: ["/api/super-admin/dashboard"],
    queryFn: () => fetchJson("/api/super-admin/dashboard"),
    enabled: user?.agentType === "super_admin",
  });

  const usersApiUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (usersQuery.trim()) params.set("query", usersQuery.trim());
    if (usersRoleFilter !== "all") params.set("role", usersRoleFilter);
    if (usersStatusFilter !== "all") params.set("status", usersStatusFilter);
    params.set("page", "1");
    params.set("pageSize", "50");
    return `/api/super-admin/users?${params.toString()}`;
  }, [usersQuery, usersRoleFilter, usersStatusFilter]);

  const usersQueryResult = useQuery<UsersResponse>({
    queryKey: [usersApiUrl],
    queryFn: () => fetchJson(usersApiUrl),
    enabled: user?.agentType === "super_admin",
  });

  const moderationUrl = `/api/super-admin/moderation/queue?${new URLSearchParams({
    query: moderationSearch, filter: moderationFilter, page: String(moderationPage),
  })}`;
  const moderationQueueQuery = useQuery<ModerationQueueResponse>({
    queryKey: [moderationUrl],
    queryFn: () => fetchJson(moderationUrl),
    enabled: user?.agentType === "super_admin",
  });

  const agenciesApiUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (agenciesQuery.trim()) params.set("query", agenciesQuery.trim());
    params.set("page", "1");
    params.set("pageSize", "30");
    return `/api/super-admin/agencies?${params.toString()}`;
  }, [agenciesQuery]);

  const agenciesQueryResult = useQuery<AgenciesResponse>({
    queryKey: [agenciesApiUrl],
    queryFn: () => fetchJson(agenciesApiUrl),
    enabled: user?.agentType === "super_admin",
  });

  const globalSearchUrl = useMemo(() => {
    if (!globalSearchQuery.trim()) return null;
    const params = new URLSearchParams({ q: globalSearchQuery.trim() });
    if (globalSearchEntity !== "all") {
      params.set("entity", globalSearchEntity);
    }
    return `/api/super-admin/search?${params.toString()}`;
  }, [globalSearchQuery, globalSearchEntity]);

  const globalSearchResult = useQuery<SearchResponse>({
    queryKey: [globalSearchUrl],
    queryFn: () => fetchJson(globalSearchUrl!),
    enabled: Boolean(globalSearchUrl) && user?.agentType === "super_admin",
  });

  const statusMutation = useMutation({
    mutationFn: async (payload: { kind: "agent" | "client"; id: number; isActive: boolean }) =>
      apiRequest("PATCH", `/api/super-admin/users/${payload.kind}/${payload.id}/status`, {
        isActive: payload.isActive,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [usersApiUrl] });
      queryClient.invalidateQueries({ queryKey: ["/api/super-admin/dashboard"] });
      toast({ title: t("superAdmin.toasts.statusUpdated") });
    },
    onError: () => {
      toast({
        title: t("superAdmin.toasts.error"),
        description: t("superAdmin.toasts.statusUpdateFailed"),
        variant: "destructive",
      });
    },
  });

  const moderationMutation = useMutation({
    mutationFn: async (payload: { uuid: string; moderationStatus: "pending" | "approved" | "rejected"; moderationReason?: string; moderationRevision?: string | null }) =>
      apiRequest("PATCH", `/api/super-admin/listings/${payload.uuid}/moderation`, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [moderationUrl] });
      setReviewing(null);
      queryClient.invalidateQueries({ queryKey: ["/api/super-admin/dashboard"] });
      toast({ title: t("superAdmin.toasts.moderationUpdated") });
    },
    onError: () => {
      toast({
        title: t("superAdmin.toasts.error"),
        description: t("superAdmin.toasts.moderationUpdateFailed"),
        variant: "destructive",
      });
    },
  });

  const dismissFraudMutation = useMutation({
    mutationFn: (listing: Listing) => apiRequest("POST", `/api/super-admin/properties/${listing.uuid}/dismiss-fraud`, {
      total: listing.fraudCount,
      reviewed: listing.fraudReviewedCount,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [moderationUrl] });
      queryClient.invalidateQueries({ queryKey: ["/api/super-admin/dashboard"] });
      queryClient.invalidateQueries({ predicate: query => String(query.queryKey[0]).includes("/fraud-count") });
      setReviewing(null);
      toast({ title: copy.dismissed });
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: [moderationUrl] });
      setReviewing(null);
      toast({ title: copy.dismissFailed, variant: "destructive" });
    },
  });

  const retryScreeningMutation = useMutation({
    mutationFn: (listing: Listing) => apiRequest("POST", `/api/super-admin/properties/${listing.uuid}/retry-screening`, { revision: listing.moderationRevision }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: [moderationUrl] });
      queryClient.invalidateQueries({ queryKey: ["/api/super-admin/dashboard"] });
      setReviewing(result.moderationStatus === "scan_error" ? result : null);
      const message = result.moderationStatus === "scan_error" ? copy.retryError
        : result.moderationStatus === "flagged" ? copy.flagged : copy.approved;
      toast({ title: message, variant: result.moderationStatus === "scan_error" ? "destructive" : "default" });
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: [moderationUrl] });
      setReviewing(null);
      toast({ title: copy.retryError, variant: "destructive" });
    },
  });

  const provisionMutation = useMutation({
    mutationFn: async (data: typeof provisionForm & { kind: typeof provisionKind }) =>
      apiRequest("POST", "/api/super-admin/provision", {
        kind: data.kind, email: data.email, name: data.name, surname: data.surname, language: data.language,
        ...(data.kind === "agency" ? {
          agencyName: data.agencyName, city: data.city, businessType: data.businessType,
        } : data.kind === "network" ? { networkName: data.networkName } : {}),
      }),
    onSuccess: (result, submitted) => {
      setLastProvisioned({ agentId: result.agentId, language: submitted.language, emailSent: result.welcomeEmailSent === true });
      setProvisionForm(previous => ({ ...previous, businessType: "" }));
      setProvisionOpen(false);
      queryClient.invalidateQueries({ queryKey: [usersApiUrl] });
      queryClient.invalidateQueries({ queryKey: [agenciesApiUrl] });
      queryClient.invalidateQueries({ queryKey: ["/api/super-admin/dashboard"] });
      toast({
        title: t(result.welcomeEmailSent === true ? "superAdmin.toasts.provisioned" : "superAdmin.toasts.provisionedEmailFailed"),
        variant: result.welcomeEmailSent === true ? "default" : "destructive",
      });
    },
    onError: (error: any) => toast({
      title: t("superAdmin.toasts.error"),
      description: error.message || t("superAdmin.toasts.provisionFailed"),
      variant: "destructive",
    }),
  });

  const resendWelcomeMutation = useMutation({
    mutationFn: async () => {
      if (!lastProvisioned) throw new Error("No provisioned user selected");
      return apiRequest("POST", `/api/super-admin/provision/${lastProvisioned.agentId}/resend-welcome`, {
        language: lastProvisioned.language,
      });
    },
    onSuccess: (result) => {
      setLastProvisioned((previous) => previous ? { ...previous, emailSent: result.sent === true } : previous);
      toast({
        title: result.sent === true
          ? t("superAdmin.toasts.welcomeResent")
          : t("superAdmin.toasts.welcomeFailed"),
        variant: result.sent === true ? "default" : "destructive",
      });
    },
    onError: (error: any) => toast({
      title: t("superAdmin.toasts.error"),
      description: error.message,
      variant: "destructive",
    }),
  });

  if (!user || user.agentType !== "super_admin") {
    return null;
  }

  return (
    <div className="min-h-screen bg-slate-50 pt-20">
      <div className="container mx-auto px-4 py-8 space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold">{t("superAdmin.title")}</h1>
            <p className="text-muted-foreground">{t("superAdmin.subtitle")}</p>
          </div>
          <Badge className="bg-emerald-600 text-white px-3 py-1">
            <ShieldCheck className="h-4 w-4 mr-1" />
            {t("superAdmin.badge")}
          </Badge>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Search className="h-5 w-5" />
              {t("superAdmin.search.title")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-3">
              <Input
                placeholder={t("superAdmin.search.placeholder")}
                value={globalSearchQuery}
                onChange={(e) => setGlobalSearchQuery(e.target.value)}
              />
              <Select value={globalSearchEntity} onValueChange={setGlobalSearchEntity}>
                <SelectTrigger className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("superAdmin.search.all")}</SelectItem>
                  <SelectItem value="users">{t("superAdmin.search.users")}</SelectItem>
                  <SelectItem value="listings">{t("superAdmin.search.listings")}</SelectItem>
                  <SelectItem value="agencies">{t("superAdmin.search.agencies")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {globalSearchResult.isFetching && (
              <div className="text-sm text-muted-foreground flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("superAdmin.search.searching")}
              </div>
            )}
            {globalSearchResult.isError && (
              <QueryState
                isLoading={false}
                isError
                t={t}
              />
            )}

            {globalSearchResult.data && (
              globalSearchResult.data.users.length +
                globalSearchResult.data.listings.length +
                globalSearchResult.data.agencies.length ===
                0 ? (
                <p className="text-sm text-muted-foreground">{t("superAdmin.search.noResults")}</p>
              ) : (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">
                      {t("superAdmin.search.users")} ({globalSearchResult.data.users.length})
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {globalSearchResult.data.users.slice(0, 5).map((result) => (
                      <div key={`${result.kind}-${result.id}`} className="text-sm">
                        <p className="font-medium">{result.name || t("superAdmin.search.noName")}</p>
                        <p className="text-muted-foreground">{result.email}</p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">
                      {t("superAdmin.search.listings")} ({globalSearchResult.data.listings.length})
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {globalSearchResult.data.listings.slice(0, 5).map((result) => (
                      <div key={result.uuid} className="text-sm">
                        <p className="font-medium">{result.title}</p>
                        <p className="text-muted-foreground">{result.city || t("superAdmin.search.noCity")}</p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">
                      {t("superAdmin.search.agencies")} ({globalSearchResult.data.agencies.length})
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {globalSearchResult.data.agencies.slice(0, 5).map((result) => (
                      <div key={result.id} className="text-sm">
                        <p className="font-medium">{result.agencyName}</p>
                        <p className="text-muted-foreground">{result.city || t("superAdmin.search.noCity")}</p>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </div>
              )
            )}
          </CardContent>
        </Card>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="grid h-auto w-full grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
            <TabsTrigger value="overview">{t("superAdmin.tabs.overview")}</TabsTrigger>
            <TabsTrigger value="access" data-testid="tab-access-management">{t("superAdmin.tabs.accessManagement")}</TabsTrigger>
            <TabsTrigger value="moderation">{t("superAdmin.tabs.moderation")}</TabsTrigger>
            <TabsTrigger value="visibility" data-testid="tab-visibility">{t("superAdmin.tabs.visibility")}</TabsTrigger>
          </TabsList>

          <TabsContent value="visibility" className="space-y-4">
            <SectionVisibilityManager />
          </TabsContent>

          <TabsContent value="overview" className="space-y-4">
            <QueryState
              isLoading={dashboardQuery.isLoading}
              isError={dashboardQuery.isError}
              t={t}
            />
            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-7 gap-3">
              {[
                { key: "totalUsers", label: t("superAdmin.stats.users"), icon: Users },
                { key: "totalAgents", label: t("superAdmin.stats.agents"), icon: Users },
                { key: "totalClients", label: t("superAdmin.stats.clients"), icon: Users },
                { key: "totalAgencies", label: t("superAdmin.stats.agencies"), icon: Home },
                { key: "totalListings", label: t("superAdmin.stats.listings"), icon: Home },
                { key: "pendingListings", label: t("superAdmin.stats.pending"), icon: ShieldCheck },
                { key: "flaggedListings", label: t("superAdmin.stats.flagged"), icon: ShieldCheck },
              ].map(({ key, label, icon: Icon }) => (
                <Card key={key}>
                  <CardContent className="pt-6">
                    <div className="flex items-center gap-2">
                      <Icon className="h-4 w-4 text-muted-foreground" />
                      <div>
                        <p className="text-xs text-muted-foreground">{label}</p>
                        <p className="text-xl font-bold">{(dashboardQuery.data as any)?.[key] ?? "-"}</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card>
              <CardHeader>
                <CardTitle>{t("superAdmin.agencies.title")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <QueryState
                  isLoading={agenciesQueryResult.isLoading}
                  isError={agenciesQueryResult.isError}
                  t={t}
                />
                <Input
                  placeholder={t("superAdmin.agencies.searchPlaceholder")}
                  value={agenciesQuery}
                  onChange={(e) => setAgenciesQuery(e.target.value)}
                />
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("superAdmin.table.agency")}</TableHead>
                      <TableHead>{t("superAdmin.table.city")}</TableHead>
                      <TableHead>{t("superAdmin.table.admin")}</TableHead>
                      <TableHead>{t("superAdmin.table.agents")}</TableHead>
                      <TableHead>{t("superAdmin.table.properties")}</TableHead>
                      <TableHead>{t("superAdmin.table.actions")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(agenciesQueryResult.data?.items || []).length === 0 &&
                      !agenciesQueryResult.isLoading &&
                      !agenciesQueryResult.isError ? (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center text-muted-foreground">
                          {t("superAdmin.empty")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      (agenciesQueryResult.data?.items || []).map((agency) => (
                        <TableRow key={agency.id}>
                          <TableCell>{agency.agencyName}</TableCell>
                          <TableCell>{agency.city || "-"}</TableCell>
                          <TableCell>{agency.adminEmail || "-"}</TableCell>
                          <TableCell>{agency.agentCount}</TableCell>
                          <TableCell>{agency.activeProperties}</TableCell>
                          <TableCell><ArchiveAgencyAction agency={agency} /></TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="access" className="space-y-4">
            <ClaimReviewQueue />
            <Card>
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
                <CardTitle>{t("superAdmin.users.title")}</CardTitle>
                <div className="flex flex-wrap gap-2">
                <ActionHistory />
                <Dialog open={provisionOpen} onOpenChange={(open) => {
                  setProvisionOpen(open);
                  if (open) setProvisionForm(previous => ({ ...previous, businessType: "" }));
                }}>
                  <DialogTrigger asChild>
                    <Button data-testid="open-professional-provision"><Plus className="mr-2 h-4 w-4" />{t("superAdmin.provisioning.title")}</Button>
                  </DialogTrigger>
                  <DialogContent className="max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                      <DialogTitle>{t("superAdmin.provisioning.title")}</DialogTitle>
                      <DialogDescription>{t("superAdmin.provisioning.description")}</DialogDescription>
                    </DialogHeader>
                    <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={(event) => {
                      event.preventDefault();
                      if (provisionKind === "agency" && !provisionForm.businessType) {
                        toast({ title: t("superAdmin.provisioning.businessTypeRequired"), variant: "destructive" });
                        return;
                      }
                      provisionMutation.mutate({ kind: provisionKind, ...provisionForm });
                    }}>
                      <Select value={provisionKind} onValueChange={(value) => {
                        setProvisionKind(value as typeof provisionKind);
                        setProvisionForm(previous => ({ ...previous, businessType: "" }));
                      }}>
                        <SelectTrigger aria-label={t("superAdmin.provisioning.kind")} data-testid="provision-kind"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="agency">{t("superAdmin.provisioning.agency")}</SelectItem>
                          <SelectItem value="agent">{t("superAdmin.provisioning.agent")}</SelectItem>
                          <SelectItem value="network">{t("superAdmin.provisioning.network")}</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input aria-label={t("superAdmin.provisioning.email")} placeholder={t("superAdmin.provisioning.email")} type="email" required value={provisionForm.email} onChange={(e) => setProvisionForm({ ...provisionForm, email: e.target.value })} />
                      <Input aria-label={t("superAdmin.provisioning.name")} placeholder={t("superAdmin.provisioning.name")} required value={provisionForm.name} onChange={(e) => setProvisionForm({ ...provisionForm, name: e.target.value })} />
                      <Input aria-label={t("superAdmin.provisioning.surname")} placeholder={t("superAdmin.provisioning.surname")} required value={provisionForm.surname} onChange={(e) => setProvisionForm({ ...provisionForm, surname: e.target.value })} />
                      {provisionKind === "agency" && (
                        <>
                          <label className="flex flex-col gap-1 text-sm font-medium sm:col-span-2">
                            {t("superAdmin.provisioning.businessType")}
                            <select
                              required
                              value={provisionForm.businessType}
                              onChange={(event) => setProvisionForm(previous => ({ ...previous, businessType: event.target.value }))}
                              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-normal"
                              aria-label={t("superAdmin.provisioning.businessType")}
                              data-testid="agency-business-type"
                            >
                              <option value="">{t("superAdmin.provisioning.businessTypePlaceholder")}</option>
                              <option value="real_estate_agency_and_management">Real Estate Agency and Management</option>
                              <option value="property_developer_and_building_contractor">Property Developer and Building Contractor</option>
                              <option value="social_landlord">Social Landlord</option>
                            </select>
                          </label>
                          <Input aria-label={t("superAdmin.provisioning.agencyName")} placeholder={t("superAdmin.provisioning.agencyName")} required value={provisionForm.agencyName} onChange={(e) => setProvisionForm({ ...provisionForm, agencyName: e.target.value })} />
                          <Input aria-label={t("superAdmin.provisioning.city")} placeholder={t("superAdmin.provisioning.city")} required value={provisionForm.city} onChange={(e) => setProvisionForm({ ...provisionForm, city: e.target.value })} />
                        </>
                      )}
                      {provisionKind === "network" && (
                        <Input aria-label={t("superAdmin.provisioning.networkName")} placeholder={t("superAdmin.provisioning.networkName")} required value={provisionForm.networkName} onChange={(e) => setProvisionForm({ ...provisionForm, networkName: e.target.value })} />
                      )}
                      <Select value={provisionForm.language} onValueChange={(language) => setProvisionForm({ ...provisionForm, language })}>
                        <SelectTrigger aria-label={t("superAdmin.provisioning.language")}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="es">Español</SelectItem>
                          <SelectItem value="en">English</SelectItem>
                          <SelectItem value="fr">Français</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button type="submit" disabled={provisionMutation.isPending} className="sm:col-span-2">
                        {provisionMutation.isPending ? t("superAdmin.loading") : t("superAdmin.provisioning.submit")}
                      </Button>
                    </form>
                  </DialogContent>
                </Dialog>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {lastProvisioned && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded border p-3 text-sm" role="status">
                    <span>
                      {t("superAdmin.provisioning.lastCreated")} #{lastProvisioned.agentId}
                      {" · "}{t(lastProvisioned.emailSent ? "superAdmin.provisioning.emailSent" : "superAdmin.toasts.welcomeFailed")}
                    </span>
                    <Button type="button" variant="outline" size="sm" onClick={() => resendWelcomeMutation.mutate()} disabled={resendWelcomeMutation.isPending}>
                      {t("superAdmin.provisioning.resend")}
                    </Button>
                  </div>
                )}
                <QueryState
                  isLoading={usersQueryResult.isLoading}
                  isError={usersQueryResult.isError}
                  t={t}
                />
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <Input
                    placeholder={t("superAdmin.users.searchPlaceholder")}
                    value={usersQuery}
                    data-testid="super-admin-users-search"
                    onChange={(e) => setUsersQuery(e.target.value)}
                  />
                  <Select value={usersRoleFilter} onValueChange={setUsersRoleFilter}>
                    <SelectTrigger>
                      <SelectValue placeholder={t("superAdmin.users.roleFilterPlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t("superAdmin.users.allRoles")}</SelectItem>
                      <SelectItem value="super_admin">{t("superAdmin.roles.superAdmin")}</SelectItem>
                      <SelectItem value="network_admin">{t("superAdmin.roles.networkAdmin")}</SelectItem>
                      <SelectItem value="agency_admin">{t("superAdmin.roles.agencyAdmin")}</SelectItem>
                      <SelectItem value="agency_member">{t("superAdmin.roles.agencyMember")}</SelectItem>
                      <SelectItem value="independent">{t("superAdmin.roles.agent")}</SelectItem>
                      <SelectItem value="client">{t("superAdmin.roles.client")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={usersStatusFilter} onValueChange={setUsersStatusFilter}>
                    <SelectTrigger>
                      <SelectValue placeholder={t("superAdmin.users.statusFilterPlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t("superAdmin.users.allStatuses")}</SelectItem>
                      <SelectItem value="active">{t("superAdmin.users.active")}</SelectItem>
                      <SelectItem value="inactive">{t("superAdmin.users.inactive")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("superAdmin.table.name")}</TableHead>
                      <TableHead>{t("superAdmin.table.email")}</TableHead>
                      <TableHead>
                        <div className="flex items-center gap-1">
                          {t("superAdmin.table.role")}
                          <Popover>
                            <PopoverTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-muted-foreground"
                                aria-label={t("superAdmin.roleGuide.open")}
                                data-testid="role-guide-trigger"
                              >
                                <Info className="h-4 w-4" aria-hidden="true" />
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent
                              align="start"
                              className="w-[min(24rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto"
                              aria-label={t("superAdmin.roleGuide.open")}
                              data-testid="role-guide"
                            >
                              <h3 className="font-semibold text-foreground">{t("superAdmin.roleGuide.open")}</h3>
                              <p className="mt-1 text-sm text-muted-foreground">{t("superAdmin.roleGuide.intro")}</p>
                              <dl className="mt-4 space-y-3 text-sm">
                                {ROLE_GUIDE.map(([label, description]) => (
                                  <div key={label}>
                                    <dt className="font-medium text-foreground">{t(label)}</dt>
                                    <dd className="mt-0.5 text-muted-foreground">{t(description)}</dd>
                                  </div>
                                ))}
                              </dl>
                              <p className="mt-4 border-t pt-3 text-sm text-muted-foreground">{t("superAdmin.roleGuide.note")}</p>
                            </PopoverContent>
                          </Popover>
                        </div>
                      </TableHead>
                      <TableHead>{t("superAdmin.table.agency")}</TableHead>
                      <TableHead>{t("superAdmin.table.network")}</TableHead>
                      <TableHead>{t("superAdmin.table.status")}</TableHead>
                      <TableHead>{t("superAdmin.table.lastLogin")}</TableHead>
                      <TableHead className="text-right">{t("superAdmin.table.actions")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(usersQueryResult.data?.items || []).length === 0 &&
                      !usersQueryResult.isLoading &&
                      !usersQueryResult.isError ? (
                      <TableRow>
                        <TableCell colSpan={8} className="text-center text-muted-foreground">
                          {t("superAdmin.empty")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      (usersQueryResult.data?.items || []).map((item) => (
                        <TableRow key={`${item.kind}-${item.id}`}>
                          <TableCell>{item.name || t("superAdmin.search.noName")}</TableCell>
                          <TableCell>{item.email}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{translateKnownValue(t, ROLE_TRANSLATION_KEYS, item.role)}</Badge>
                          </TableCell>
                          <TableCell>
                            {item.agency || "-"}
                            {item.agency && (
                              <p className="text-xs text-muted-foreground">
                                {t("superAdmin.table.businessType")}:{" "}
                                {item.agencyBusinessType
                                  ? translateKnownValue(t, BUSINESS_TYPE_TRANSLATION_KEYS, item.agencyBusinessType)
                                  : t("superAdmin.table.businessTypeUnclassified")}
                              </p>
                            )}
                            {item.agencyRole && <p className="text-xs text-muted-foreground">{t(item.agencyRole === "admin" ? "superAdmin.roles.agencyAdmin" : "superAdmin.roles.agencyMember")}</p>}
                          </TableCell>
                          <TableCell>
                            {item.network || "-"}
                            {item.role === "network_admin" && !item.network && <p className="text-xs text-destructive">{t("superAdmin.roleGuide.missingNetwork")}</p>}
                          </TableCell>
                          <TableCell>
                            <Badge variant={item.status === "active" ? "default" : "secondary"}>
                              {translateKnownValue(t, STATUS_TRANSLATION_KEYS, item.status)}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            {item.lastLoginAt ? new Date(item.lastLoginAt).toLocaleString(language) : "-"}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex flex-wrap justify-end gap-2">
                            <UserAccessActions user={item} onChanged={() => {
                              queryClient.invalidateQueries({ queryKey: [usersApiUrl] });
                              queryClient.invalidateQueries({ queryKey: ["/api/super-admin/dashboard"] });
                            }} />
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={statusMutation.isPending}
                              onClick={() =>
                                statusMutation.mutate({
                                  kind: item.kind,
                                  id: item.id,
                                  isActive: item.status !== "active",
                                })
                              }
                            >
                              {item.status === "active"
                                ? t("superAdmin.users.deactivate")
                                : t("superAdmin.users.reactivate")}
                            </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="moderation" className="space-y-4">
            <p className="text-sm text-muted-foreground">{copy.checking}</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <Input placeholder={copy.search} value={moderationSearch} onChange={e => { setModerationSearch(e.target.value); setModerationPage(1); }} />
              <Select value={moderationFilter} onValueChange={value => { setModerationFilter(value); setModerationPage(1); }}>
                <SelectTrigger className="sm:w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{copy.all}</SelectItem>
                  <SelectItem value="content">{copy.content}</SelectItem>
                  <SelectItem value="fraud">{copy.fraud}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <QueryState
              isLoading={moderationQueueQuery.isLoading}
              isError={moderationQueueQuery.isError}
              t={t}
            />
            <Card><CardHeader><CardTitle>{copy.title} · {copy.total}: {moderationQueueQuery.data?.total ?? 0}</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {(moderationQueueQuery.data?.items || []).map(listing => (
                  <div key={listing.uuid} className="flex flex-wrap items-center justify-between gap-2 border rounded-md p-3">
                    <div><p className="font-medium">{listing.title}</p>
                      <p className="text-sm text-muted-foreground">
                        {listing.moderationRevision && ["flagged", "scan_error", "rejected"].includes(listing.moderationStatus)
                          ? copy[listing.moderationStatus as "flagged" | "scan_error" | "rejected"] : ""}
                        {pendingFraudReports(listing.fraudCount, listing.fraudReviewedCount) > 0
                          ? ` · ${copy.fraud}: ${pendingFraudReports(listing.fraudCount, listing.fraudReviewedCount)}` : ""}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => { setReviewing(listing); setReviewReason(""); }}>{copy.preview}</Button>
                  </div>
                ))}
                {moderationQueueQuery.data?.total === 0 && <p className="text-sm text-muted-foreground">{t("superAdmin.empty")}</p>}
                <div className="flex items-center justify-between gap-2 pt-2">
                  <Button variant="outline" size="sm" disabled={moderationPage <= 1} onClick={() => setModerationPage(p => p - 1)}>{copy.previous}</Button>
                  <span className="text-sm">{copy.page} {moderationPage}</span>
                  <Button variant="outline" size="sm" disabled={moderationPage * 20 >= (moderationQueueQuery.data?.total || 0)} onClick={() => setModerationPage(p => p + 1)}>{copy.next}</Button>
                </div>
              </CardContent>
            </Card>
            <Dialog open={!!reviewing} onOpenChange={open => { if (!open) setReviewing(null); }}>
              <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
                <DialogHeader><DialogTitle>{reviewing?.title}</DialogTitle><DialogDescription>{copy.title}</DialogDescription></DialogHeader>
                {reviewing && <>
                  <p className="font-medium">{copy.description}</p><p className="whitespace-pre-wrap">{reviewing.description}</p>
                  <p className="font-medium">{copy.items}: {(reviewing.moderationFlaggedItems || []).join(", ") || "—"}</p>
                  <p className="font-medium">{copy.fraud}: {pendingFraudReports(reviewing.fraudCount, reviewing.fraudReviewedCount)}</p>
                  <p className="font-medium">{copy.images}</p>
                  <div className="grid grid-cols-2 gap-2">{(reviewing.imageUrls || []).map((image, index) => <img className="w-full rounded object-cover" src={image} key={`${image}-${index}`} alt={`${copy.images} ${index + 1}`} />)}</div>
                  <Input placeholder={copy.reason} value={reviewReason} onChange={e => setReviewReason(e.target.value)} />
                  {pendingFraudReports(reviewing.fraudCount, reviewing.fraudReviewedCount) > 0 &&
                    <p className="text-sm text-muted-foreground">{copy.dismissInfo}</p>}
                  {reviewing.moderationRevision && reviewing.moderationStatus === "flagged" &&
                    <p className="text-sm text-muted-foreground">{copy.dismissContentInfo}</p>}
                  <div className="flex flex-wrap gap-2">
                    {reviewing.moderationStatus === "scan_error" && reviewing.moderationRevision &&
                      <Button variant="outline" disabled={retryScreeningMutation.isPending || moderationMutation.isPending || dismissFraudMutation.isPending} onClick={() => retryScreeningMutation.mutate(reviewing)}>{retryScreeningMutation.isPending ? copy.scanning : copy.retry}</Button>}
                    {reviewing.moderationRevision && ["flagged", "scan_error", "rejected"].includes(reviewing.moderationStatus) &&
                      <Button disabled={retryScreeningMutation.isPending || moderationMutation.isPending || dismissFraudMutation.isPending} onClick={() => moderationMutation.mutate({uuid: reviewing.uuid, moderationStatus: "approved", moderationRevision: reviewing.moderationRevision})}>{reviewing.moderationStatus === "flagged" ? copy.dismissContent : copy.approve}</Button>}
                    {pendingFraudReports(reviewing.fraudCount, reviewing.fraudReviewedCount) > 0 &&
                      <Button variant="outline" disabled={retryScreeningMutation.isPending || dismissFraudMutation.isPending || moderationMutation.isPending} onClick={() => dismissFraudMutation.mutate(reviewing)}>{copy.dismissFraud}</Button>}
                    <Button variant="destructive" disabled={retryScreeningMutation.isPending || moderationMutation.isPending || dismissFraudMutation.isPending} onClick={() => moderationMutation.mutate({uuid: reviewing.uuid, moderationStatus: "rejected", moderationRevision: reviewing.moderationRevision, moderationReason: reviewReason})}>{copy.reject}</Button>
                  </div>
                </>}
              </DialogContent>
            </Dialog>
          </TabsContent>

        </Tabs>
      </div>
    </div>
  );
}
