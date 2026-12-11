import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useUser } from "@/contexts/user-context";
import { useLanguage } from "@/contexts/language-context";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type Claim = {
  id: number; profileType: "agent" | "agency"; approvalStatus: "pending" | "approved" | "rejected";
  reason: string | null; submittedAt: string | null; profile: Record<string, unknown>;
};
type ClaimsResponse = { claims: Claim[] };

const copy = {
  en: {
    banner: "Your profile claim is being reviewed or needs changes.", open: "View claim",
    title: "My profile claims", intro: "Edit your profile privately while it is reviewed. It becomes public only after approval.",
    pending: "Pending approval", approved: "Approved and public", rejected: "Changes requested",
    reason: "Reason", support: "Need help?", resubmit: "Submit for review again",
    save: "Save profile", saved: "Profile saved", submitted: "Submitted for review",
    failed: "Could not save your changes", empty: "You have no profile claims.", loading: "Loading…", error: "Could not load your claims.",
    agent: "Agent profile", agency: "Agency profile", comma: "Separate entries with commas",
    name: "Name", surname: "Surname", phone: "Phone", city: "City", description: "Public description",
    avatar: "Photo URL", experience: "Years of experience", neighborhoods: "Areas served", languages: "Languages",
    agencyName: "Agency name", address: "Address", logo: "Logo URL", website: "Website", since: "Active since",
    instagram: "Instagram URL", facebook: "Facebook URL", linkedin: "LinkedIn URL",
    login: "Log in",
  },
  es: {
    banner: "Tu solicitud de perfil está en revisión o necesita cambios.", open: "Ver solicitud",
    title: "Mis solicitudes de perfil", intro: "Edita tu perfil de forma privada mientras se revisa. Solo será público después de la aprobación.",
    pending: "Pendiente de aprobación", approved: "Aprobado y público", rejected: "Se necesitan cambios",
    reason: "Motivo", support: "¿Necesitas ayuda?", resubmit: "Volver a enviar para revisión",
    save: "Guardar perfil", saved: "Perfil guardado", submitted: "Solicitud enviada para revisión",
    failed: "No se pudieron guardar los cambios", empty: "No tienes solicitudes de perfil.", loading: "Cargando…", error: "No se pudieron cargar tus solicitudes.",
    agent: "Perfil de agente", agency: "Perfil de agencia", comma: "Separa los elementos con comas",
    name: "Nombre", surname: "Apellidos", phone: "Teléfono", city: "Ciudad", description: "Descripción pública",
    avatar: "URL de la foto", experience: "Años de experiencia", neighborhoods: "Zonas de trabajo", languages: "Idiomas",
    agencyName: "Nombre de la agencia", address: "Dirección", logo: "URL del logo", website: "Página web", since: "Activa desde",
    instagram: "URL de Instagram", facebook: "URL de Facebook", linkedin: "URL de LinkedIn",
    login: "Iniciar sesión",
  },
  fr: {
    banner: "Votre demande de profil est en cours d'examen ou nécessite des modifications.", open: "Voir la demande",
    title: "Mes demandes de profil", intro: "Modifiez votre profil en privé pendant son examen. Il ne sera public qu'après approbation.",
    pending: "En attente d'approbation", approved: "Approuvé et public", rejected: "Modifications demandées",
    reason: "Motif", support: "Besoin d'aide ?", resubmit: "Soumettre à nouveau",
    save: "Enregistrer le profil", saved: "Profil enregistré", submitted: "Demande soumise",
    failed: "Impossible d'enregistrer les modifications", empty: "Vous n'avez aucune demande de profil.", loading: "Chargement…", error: "Impossible de charger vos demandes.",
    agent: "Profil d'agent", agency: "Profil d'agence", comma: "Séparez les éléments par des virgules",
    name: "Prénom", surname: "Nom", phone: "Téléphone", city: "Ville", description: "Description publique",
    avatar: "URL de la photo", experience: "Années d'expérience", neighborhoods: "Zones couvertes", languages: "Langues",
    agencyName: "Nom de l'agence", address: "Adresse", logo: "URL du logo", website: "Site web", since: "Active depuis",
    instagram: "URL Instagram", facebook: "URL Facebook", linkedin: "URL LinkedIn", login: "Se connecter",
  },
  it: {
    banner: "La richiesta del tuo profilo è in revisione o richiede modifiche.", open: "Vedi richiesta",
    title: "Le mie richieste di profilo", intro: "Modifica il profilo privatamente durante la revisione. Sarà pubblico solo dopo l'approvazione.",
    pending: "In attesa di approvazione", approved: "Approvato e pubblico", rejected: "Modifiche richieste",
    reason: "Motivo", support: "Hai bisogno di aiuto?", resubmit: "Invia di nuovo",
    save: "Salva profilo", saved: "Profilo salvato", submitted: "Richiesta inviata",
    failed: "Impossibile salvare le modifiche", empty: "Non hai richieste di profilo.", loading: "Caricamento…", error: "Impossibile caricare le richieste.",
    agent: "Profilo agente", agency: "Profilo agenzia", comma: "Separa gli elementi con virgole",
    name: "Nome", surname: "Cognome", phone: "Telefono", city: "Città", description: "Descrizione pubblica",
    avatar: "URL della foto", experience: "Anni di esperienza", neighborhoods: "Zone servite", languages: "Lingue",
    agencyName: "Nome agenzia", address: "Indirizzo", logo: "URL del logo", website: "Sito web", since: "Attiva dal",
    instagram: "URL Instagram", facebook: "URL Facebook", linkedin: "URL LinkedIn", login: "Accedi",
  },
} as const;
function useCopy() { const { language } = useLanguage(); return copy[language]; }

export function ClaimStatusBanner() {
  const { user } = useUser();
  const c = useCopy();
  const claims = useQuery<ClaimsResponse>({
    queryKey: ["/api/claims/mine", user?.isClient ? "client" : "agent", user?.id],
    queryFn: () => apiRequest("GET", "/api/claims/mine"),
    enabled: !!user, staleTime: 0, refetchInterval: 30_000, refetchOnWindowFocus: true,
  });
  if (claims.isError || !claims.data?.claims?.some(claim => claim.approvalStatus !== "approved")) return null;
  return <Alert className="mb-4 border-amber-300 bg-amber-50"><AlertDescription className="flex flex-wrap gap-2 items-center">
    {c.banner} <Link href="/mis-solicitudes"><span className="font-medium underline">{c.open}</span></Link>
  </AlertDescription></Alert>;
}

function ClaimEditor({ claim }: { claim: Claim }) {
  const c = useCopy(); const queryClient = useQueryClient(); const { toast } = useToast();
  const [values, setValues] = useState<Record<string, unknown>>(claim.profile);
  const [arrayValues, setArrayValues] = useState<Record<string, string>>(() => Object.fromEntries(
    ["influenceNeighborhoods", "languagesSpoken", "agencyInfluenceNeighborhoods", "agencySupportedLanguages"]
      .map(key => [key, Array.isArray(claim.profile[key]) ? (claim.profile[key] as string[]).join(", ") : ""]),
  ));
  const [social, setSocial] = useState<Record<string, string>>((claim.profile[claim.profileType === "agent" ? "socialMedia" : "agencySocialMedia"] as Record<string, string>) || {});
  const payload = () => ({
    ...values, ...Object.fromEntries(Object.keys(values).filter(key => key in arrayValues)
      .map(key => [key, arrayValues[key].split(",").map(s => s.trim()).filter(Boolean)])),
    [claim.profileType === "agent" ? "socialMedia" : "agencySocialMedia"]: social,
  });
  const save = useMutation({
    mutationFn: () => apiRequest("PATCH", `/api/claims/mine/${claim.id}`, payload()),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/claims/mine"] }); toast({ title: c.saved }); },
    onError: () => toast({ title: c.failed, variant: "destructive" }),
  });
  const resubmit = useMutation({
    mutationFn: async () => {
      await apiRequest("PATCH", `/api/claims/mine/${claim.id}`, payload());
      return apiRequest("POST", `/api/claims/mine/${claim.id}/resubmit`, {});
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/claims/mine"] }); toast({ title: c.submitted }); },
    onError: () => toast({ title: c.failed, variant: "destructive" }),
  });
  const fields = claim.profileType === "agent"
    ? [["name", c.name], ["surname", c.surname], ["phone", c.phone], ["city", c.city], ["description", c.description], ["avatar", c.avatar], ["yearsOfExperience", c.experience], ["influenceNeighborhoods", c.neighborhoods], ["languagesSpoken", c.languages]]
    : [["agencyName", c.agencyName], ["agencyPhone", c.phone], ["city", c.city], ["agencyAddress", c.address], ["agencyDescription", c.description], ["agencyLogo", c.logo], ["agencyWebsite", c.website], ["agencyActiveSince", c.since], ["agencyInfluenceNeighborhoods", c.neighborhoods], ["agencySupportedLanguages", c.languages]];
  const arrayKeys = new Set(["influenceNeighborhoods", "languagesSpoken", "agencyInfluenceNeighborhoods", "agencySupportedLanguages"]);
  const change = (key: string, value: string) => {
    if (arrayKeys.has(key)) return setArrayValues(old => ({ ...old, [key]: value }));
    setValues(old => ({ ...old, [key]: key === "yearsOfExperience" ? (value === "" ? null : Number(value)) : value }));
  };
  return <Card data-testid={`claim-editor-${claim.id}`}><CardHeader><CardTitle>{claim.profileType === "agent" ? c.agent : c.agency}</CardTitle>
    <p className="font-medium">{c[claim.approvalStatus]}</p></CardHeader><CardContent className="space-y-4">
    {claim.reason && <Alert><AlertDescription><strong>{c.reason}:</strong> {claim.reason}</AlertDescription></Alert>}
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-2">{fields.map(([key, label]) => <label key={key} className="space-y-1 text-sm font-medium">
        <span>{label}</span>{key.toLowerCase().includes("description")
          ? <Textarea value={String(values[key] ?? "")} onChange={e => change(key, e.target.value)} />
          : <Input data-testid={`claim-field-${key}`} type={key === "yearsOfExperience" ? "number" : "text"} min={key === "yearsOfExperience" ? 0 : undefined}
              value={arrayKeys.has(key) ? arrayValues[key] : String(values[key] ?? "")}
              onChange={e => change(key, e.target.value)} />}
        {arrayKeys.has(key) && <span className="block text-xs font-normal text-muted-foreground">{c.comma}</span>}
      </label>)}</div>
      <div className="grid gap-4 sm:grid-cols-3">{(["instagram", "facebook", "linkedin"] as const).map(key => <label key={key} className="space-y-1 text-sm font-medium"><span>{c[key]}</span><Input value={social[key] || ""} onChange={e => setSocial(v => ({ ...v, [key]: e.target.value }))} /></label>)}</div>
      <Button type="submit" disabled={save.isPending}>{c.save}</Button>
    </form>
    {claim.approvalStatus === "rejected" && <div className="flex gap-3 items-center"><Button variant="outline" disabled={resubmit.isPending || save.isPending} onClick={() => resubmit.mutate()}>{c.resubmit}</Button><Link href="/realista-pro#reclamar-perfil"><span className="text-sm underline">{c.support}</span></Link></div>}
  </CardContent></Card>;
}

export function ClaimSetupPage() {
  const c = useCopy(); const { user, isLoading } = useUser();
  const result = useQuery<ClaimsResponse>({
    queryKey: ["/api/claims/mine", user?.isClient ? "client" : "agent", user?.id],
    queryFn: () => apiRequest("GET", "/api/claims/mine"), enabled: !!user, staleTime: 0, refetchOnWindowFocus: true,
  });
  return <main className="mx-auto max-w-4xl space-y-5 px-4 py-24">
    <h1 className="text-3xl font-bold">{c.title}</h1><p className="text-muted-foreground">{c.intro}</p>
    {(isLoading || result.isLoading && !!user) && <p>{c.loading}</p>}
    {!isLoading && !user && <Link href="/iniciar-sesion"><Button>{c.login}</Button></Link>}
    {result.isError && <p className="text-destructive">{c.error}</p>}
    {result.data?.claims?.length === 0 && <p>{c.empty}</p>}
    {!result.isError && result.data?.claims?.map(claim => <ClaimEditor key={`${claim.id}-${claim.approvalStatus}`} claim={claim} />)}
  </main>;
}
