import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Network, Building, Users, Home, Plus, Search, UserMinus, UserPlus, ExternalLink, BarChart3 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface Agency {
  id: number;
  uuid: string;
  agencyName: string;
  slug: string | null;
  agencyLogo: string | null;
  city: string | null;
  agentCount?: number;
  propertyCount?: number;
}

interface NetworkData {
  id: number;
  uuid: string;
  name: string;
  slug: string | null;
  logo: string | null;
  agencies: Agency[];
  stats: {
    totalAgencies: number;
    totalAgents: number;
    totalProperties: number;
    totalClients: number;
  };
}

interface Props {
  networkId?: number | null;
}

export function NetworkManagement({ networkId }: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [agencySearchQuery, setAgencySearchQuery] = useState("");
  const [isAddAgencyOpen, setIsAddAgencyOpen] = useState(false);
  const [isCreateAgencyOpen, setIsCreateAgencyOpen] = useState(false);
  const [isDetachOpen, setIsDetachOpen] = useState(false);
  const [agencyToDetach, setAgencyToDetach] = useState<Agency | null>(null);
  const [newAgency, setNewAgency] = useState({ name: "", city: "" });

  const managementKey = ["/api/networks", networkId, "management"];
  const { data: networkData, isLoading } = useQuery<NetworkData>({
    queryKey: managementKey,
    queryFn: async () => {
      const response = await fetch(`/api/networks/${networkId}/management`, { credentials: "include" });
      if (!response.ok) throw new Error("No se pudieron cargar los datos de la red");
      return response.json();
    },
    enabled: Boolean(networkId),
  });

  const { data: availableAgencies, isLoading: isLoadingAvailable } = useQuery<Agency[]>({
    queryKey: ["/api/networks/available-agencies", agencySearchQuery],
    queryFn: async () => {
      const response = await fetch(`/api/networks/available-agencies/${encodeURIComponent(agencySearchQuery)}`, {
        credentials: "include",
      });
      if (!response.ok) throw new Error("No se pudieron buscar agencias");
      return response.json();
    },
    enabled: isAddAgencyOpen && agencySearchQuery.trim().length >= 2,
  });

  const refreshNetwork = () => {
    queryClient.invalidateQueries({ queryKey: managementKey });
    queryClient.invalidateQueries({ queryKey: ["/api/networks/available-agencies"] });
  };

  const attachAgencyMutation = useMutation({
    mutationFn: (agencyId: number) => apiRequest("POST", `/api/networks/${networkId}/agencies/${agencyId}`),
    onSuccess: () => {
      refreshNetwork();
      setIsAddAgencyOpen(false);
      setAgencySearchQuery("");
      toast({ title: "Agencia añadida", description: "La agencia se ha añadido a la red." });
    },
    onError: (error: any) => toast({
      title: "Error",
      description: error.message || "No se pudo añadir la agencia.",
      variant: "destructive",
    }),
  });

  const createAgencyMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/network-admin/agencies", newAgency),
    onSuccess: () => {
      refreshNetwork();
      setIsCreateAgencyOpen(false);
      setNewAgency({ name: "", city: "" });
      toast({ title: "Agencia creada", description: "La agencia ya forma parte de tu red." });
    },
    onError: (error: any) => toast({
      title: "Error",
      description: error.message || "No se pudo crear la agencia.",
      variant: "destructive",
    }),
  });

  const detachAgencyMutation = useMutation({
    mutationFn: (agencyId: number) => apiRequest("DELETE", `/api/networks/${networkId}/agencies/${agencyId}`),
    onSuccess: () => {
      refreshNetwork();
      setIsDetachOpen(false);
      setAgencyToDetach(null);
      toast({ title: "Agencia desvinculada", description: "La agencia sigue existiendo, pero ya no pertenece a la red." });
    },
    onError: (error: any) => toast({
      title: "Error",
      description: error.message || "No se pudo desvincular la agencia.",
      variant: "destructive",
    }),
  });

  const filteredAgencies = (networkData?.agencies ?? []).filter((agency) =>
    agency.agencyName.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );

  if (isLoading) {
    return (
      <div className="mx-auto max-w-6xl space-y-6">
        <Skeleton className="h-12 w-64" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          {[1, 2, 3, 4].map((item) => <Skeleton key={item} className="h-24" />)}
        </div>
        <Skeleton className="h-96" />
      </div>
    );
  }

  if (!networkData) {
    return (
      <Card className="mx-auto max-w-6xl">
        <CardContent className="py-12 text-center">
          <Network className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
          <h2 className="mb-2 text-lg font-semibold">No se encontró la red</h2>
          <p className="text-muted-foreground">No tienes acceso a ninguna red de agencias.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {networkData.logo ? (
            <img src={networkData.logo} alt={networkData.name} className="h-14 w-14 rounded-lg object-contain" />
          ) : (
            <div className="rounded-lg bg-orange-100 p-3"><Network className="h-8 w-8 text-orange-600" /></div>
          )}
          <div>
            <h1 className="text-2xl font-bold">{networkData.name}</h1>
            <p className="text-muted-foreground">Gestiona las agencias de tu red.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setIsAddAgencyOpen(true)}>
            <UserPlus className="mr-2 h-4 w-4" /> Añadir agencia existente
          </Button>
          <Button onClick={() => setIsCreateAgencyOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> Crear agencia
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        {[
          { label: "Agencias", value: networkData.stats.totalAgencies, icon: Building },
          { label: "Agentes", value: networkData.stats.totalAgents, icon: Users },
          { label: "Propiedades", value: networkData.stats.totalProperties, icon: Home },
          { label: "Clientes", value: networkData.stats.totalClients, icon: BarChart3 },
        ].map(({ label, value, icon: Icon }) => (
          <Card key={label}>
            <CardContent className="flex items-center gap-4 pt-6">
              <div className="rounded-lg bg-muted p-2"><Icon className="h-5 w-5 text-primary" /></div>
              <div>
                <p className="text-2xl font-bold">{value}</p>
                <p className="text-sm text-muted-foreground">{label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <CardTitle>Agencias de la red</CardTitle>
              <CardDescription>Consulta y gestiona las agencias asociadas a {networkData.name}.</CardDescription>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Buscar agencia..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="w-64 pl-9"
                data-testid="input-search-agencies"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {filteredAgencies.length === 0 ? (
            <div className="py-12 text-center">
              <Building className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
              <h3 className="mb-2 text-lg font-semibold">{searchQuery ? "No se encontraron agencias" : "Sin agencias aún"}</h3>
              <p className="mb-4 text-muted-foreground">
                {searchQuery ? "Prueba con otro término de búsqueda." : "Añade o crea una agencia para empezar."}
              </p>
              {!searchQuery && (
                <div className="flex justify-center gap-2">
                  <Button variant="outline" onClick={() => setIsAddAgencyOpen(true)}>Añadir existente</Button>
                  <Button onClick={() => setIsCreateAgencyOpen(true)}>Crear agencia</Button>
                </div>
              )}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agencia</TableHead>
                  <TableHead>Ciudad</TableHead>
                  <TableHead className="text-center">Agentes</TableHead>
                  <TableHead className="text-center">Propiedades</TableHead>
                  <TableHead className="text-right">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredAgencies.map((agency) => (
                  <TableRow key={agency.id} data-testid={`row-agency-${agency.id}`}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        {agency.agencyLogo ? (
                          <img src={agency.agencyLogo} alt={agency.agencyName} className="h-10 w-10 rounded object-contain" />
                        ) : (
                          <div className="flex h-10 w-10 items-center justify-center rounded bg-muted"><Building className="h-5 w-5 text-muted-foreground" /></div>
                        )}
                        <span className="font-medium">{agency.agencyName}</span>
                      </div>
                    </TableCell>
                    <TableCell>{agency.city || "Sin especificar"}</TableCell>
                    <TableCell className="text-center">{agency.agentCount ?? 0}</TableCell>
                    <TableCell className="text-center">{agency.propertyCount ?? 0}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-2">
                        {agency.slug && (
                          <Link href={`/agencias/${agency.slug}`}>
                            <Button variant="ghost" size="sm" aria-label={`Ver ${agency.agencyName}`}>
                              <ExternalLink className="h-4 w-4" />
                            </Button>
                          </Link>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-red-600 hover:bg-red-50 hover:text-red-700"
                          onClick={() => { setAgencyToDetach(agency); setIsDetachOpen(true); }}
                          aria-label={`Desvincular ${agency.agencyName}`}
                        >
                          <UserMinus className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={isCreateAgencyOpen} onOpenChange={setIsCreateAgencyOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Crear agencia para la red</DialogTitle>
            <DialogDescription>La nueva agencia será gratuita y tendrá acceso completo a la plataforma.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="network-agency-name">Nombre de la agencia</Label>
              <Input id="network-agency-name" value={newAgency.name} onChange={(event) => setNewAgency({ ...newAgency, name: event.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="network-agency-city">Ciudad</Label>
              <Input id="network-agency-city" value={newAgency.city} onChange={(event) => setNewAgency({ ...newAgency, city: event.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsCreateAgencyOpen(false)}>Cancelar</Button>
            <Button onClick={() => createAgencyMutation.mutate()} disabled={newAgency.name.trim().length < 2 || createAgencyMutation.isPending}>
              Crear agencia
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isAddAgencyOpen} onOpenChange={setIsAddAgencyOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Añadir agencia existente</DialogTitle>
            <DialogDescription>Busca agencias independientes para asociarlas a {networkData.name}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="network-agency-search">Buscar agencia</Label>
              <Input
                id="network-agency-search"
                placeholder="Escribe al menos 2 caracteres"
                value={agencySearchQuery}
                onChange={(event) => setAgencySearchQuery(event.target.value)}
              />
            </div>
            {isLoadingAvailable && <Skeleton className="h-16" />}
            {availableAgencies?.map((agency) => (
              <div key={agency.id} className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <p className="font-medium">{agency.agencyName}</p>
                  <p className="text-sm text-muted-foreground">{agency.city || "Sin ciudad"}</p>
                </div>
                <Button size="sm" onClick={() => attachAgencyMutation.mutate(agency.id)} disabled={attachAgencyMutation.isPending}>
                  Añadir
                </Button>
              </div>
            ))}
            {agencySearchQuery.trim().length >= 2 && !isLoadingAvailable && !availableAgencies?.length && (
              <p className="py-4 text-center text-sm text-muted-foreground">No se encontraron agencias disponibles.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={isDetachOpen} onOpenChange={setIsDetachOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Desvincular agencia</DialogTitle>
            <DialogDescription>
              ¿Quieres desvincular <strong>{agencyToDetach?.agencyName}</strong>? La agencia y sus datos seguirán existiendo.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsDetachOpen(false)}>Cancelar</Button>
            <Button
              variant="destructive"
              onClick={() => agencyToDetach && detachAgencyMutation.mutate(agencyToDetach.id)}
              disabled={detachAgencyMutation.isPending}
            >
              Desvincular
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
