import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLanguage } from "@/contexts/language-context";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type Review = {
  id: number; profileType: "agent" | "agency"; status: "pending" | "approved" | "rejected";
  agentName: string | null; agentSurname: string | null; agencyName: string | null;
  submittedAt: string | null; verifiedAt: string; reviewedAt: string | null; reason: string | null;
  claimant: { name: string | null; surname: string | null; email: string } | null;
};
const words = {
  es: { title: "Solicitudes de perfil", description: "Revisa las solicitudes verificadas antes de activar sus perfiles públicos.",
    search: "Buscar perfil o solicitante", all: "Todas", pending: "Pendientes", approved: "Aprobadas", rejected: "Rechazadas",
    agent: "Agente", agency: "Agencia", claimant: "Solicitante", date: "Enviada", review: "Revisar",
    approve: "Aprobar y publicar", reject: "Rechazar", reason: "Motivo del rechazo", reasonHint: "Explica qué debe cambiar el solicitante.",
    empty: "No se encontraron solicitudes.", error: "No se pudieron cargar las solicitudes.", loading: "Cargando…",
    saved: "Decisión guardada", mailFailed: "Decisión guardada, pero no se pudo enviar el correo.", fail: "No se pudo guardar la decisión.", cancel: "Cancelar", profile: "Datos del perfil", profileError: "No se pudieron cargar los datos del perfil.", previous: "Anterior", next: "Siguiente", page: "Página" },
  en: { title: "Profile claims", description: "Review verified claims before their profiles become public.",
    search: "Search profiles or claimants", all: "All", pending: "Pending", approved: "Approved", rejected: "Rejected",
    agent: "Agent", agency: "Agency", claimant: "Claimant", date: "Submitted", review: "Review",
    approve: "Approve and publish", reject: "Reject", reason: "Rejection reason", reasonHint: "Explain what the claimant should change.",
    empty: "No claims found.", error: "Could not load claims.", loading: "Loading…",
    saved: "Decision saved", mailFailed: "Decision saved, but the email could not be sent.", fail: "Could not save the decision.", cancel: "Cancel", profile: "Profile information", profileError: "Could not load profile information.", previous: "Previous", next: "Next", page: "Page" },
  fr: { title: "Demandes de profil", description: "Examinez les demandes vérifiées avant leur publication.",
    search: "Rechercher un profil ou un demandeur", all: "Toutes", pending: "En attente", approved: "Approuvées", rejected: "Refusées",
    agent: "Agent", agency: "Agence", claimant: "Demandeur", date: "Soumise", review: "Examiner",
    approve: "Approuver et publier", reject: "Refuser", reason: "Motif du refus", reasonHint: "Expliquez les modifications nécessaires.",
    empty: "Aucune demande.", error: "Impossible de charger les demandes.", loading: "Chargement…",
    saved: "Décision enregistrée", mailFailed: "Décision enregistrée, mais l'email n'a pas pu être envoyé.", fail: "Impossible d'enregistrer la décision.", cancel: "Annuler", profile: "Données du profil", profileError: "Impossible de charger le profil.", previous: "Précédent", next: "Suivant", page: "Page" },
  it: { title: "Richieste di profilo", description: "Esamina le richieste verificate prima della pubblicazione.",
    search: "Cerca profilo o richiedente", all: "Tutte", pending: "In attesa", approved: "Approvate", rejected: "Rifiutate",
    agent: "Agente", agency: "Agenzia", claimant: "Richiedente", date: "Inviata", review: "Esamina",
    approve: "Approva e pubblica", reject: "Rifiuta", reason: "Motivo del rifiuto", reasonHint: "Spiega le modifiche necessarie.",
    empty: "Nessuna richiesta trovata.", error: "Impossibile caricare le richieste.", loading: "Caricamento…",
    saved: "Decisione salvata", mailFailed: "Decisione salvata, ma l'email non è stata inviata.", fail: "Impossibile salvare la decisione.", cancel: "Annulla", profile: "Dati del profilo", profileError: "Impossibile caricare il profilo.", previous: "Precedente", next: "Successivo", page: "Pagina" },
} as const;

export function ClaimReviewQueue() {
  const { language } = useLanguage(); const c = words[language];
  const [query, setQuery] = useState(""); const [status, setStatus] = useState("pending");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Review | null>(null); const [reason, setReason] = useState("");
  const queryClient = useQueryClient(); const { toast } = useToast();
  const url = `/api/super-admin/profile-claims?${new URLSearchParams({ q: query, status, page: String(page) })}`;
  const claims = useQuery<{ items: Review[] }>({ queryKey: [url], queryFn: () => apiRequest("GET", url) });
  const detail = useQuery<{ profile: Record<string, unknown> }>({
    queryKey: ["/api/super-admin/profile-claims", selected?.id],
    queryFn: () => apiRequest("GET", `/api/super-admin/profile-claims/${selected!.id}`), enabled: !!selected,
  });
  const review = useMutation({
    mutationFn: (decision: "approved" | "rejected") => apiRequest("POST", `/api/super-admin/profile-claims/${selected!.id}/review`, { decision, reason }),
    onSuccess: result => {
      setSelected(null); setReason("");
      queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/super-admin/profile-claims") });
      toast({ title: result.emailSent ? c.saved : c.mailFailed, variant: result.emailSent ? "default" : "destructive" });
    },
    onError: () => {
      queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/super-admin/profile-claims") });
      toast({ title: c.fail, variant: "destructive" });
    },
  });
  return <Card data-testid="claim-review-queue"><CardHeader><CardTitle>{c.title}</CardTitle><p className="text-sm text-muted-foreground">{c.description}</p></CardHeader>
    <CardContent className="space-y-4"><div className="flex flex-wrap gap-2">
      <Input className="max-w-sm" aria-label={c.search} placeholder={c.search} value={query} onChange={e => { setPage(1); setQuery(e.target.value); }} />
      <Select value={status} onValueChange={value => { setPage(1); setStatus(value); }}><SelectTrigger className="w-44" aria-label={c.title}><SelectValue /></SelectTrigger>
        <SelectContent>{(["pending", "approved", "rejected", "all"] as const).map(s => <SelectItem value={s} key={s}>{c[s]}</SelectItem>)}</SelectContent></Select>
    </div>
    {claims.isLoading && <p>{c.loading}</p>}{claims.isError && <p className="text-destructive">{c.error}</p>}
    {claims.data?.items.length === 0 && <p className="text-muted-foreground">{c.empty}</p>}
    <div className="space-y-2">{claims.data?.items.map(item => <article key={item.id} data-testid={`claim-review-${item.id}`} className="flex flex-wrap items-center justify-between gap-3 rounded border p-3">
      <div className="text-sm space-y-1"><p className="font-semibold">{item.profileType === "agent" ? [item.agentName, item.agentSurname].filter(Boolean).join(" ") : item.agencyName} · {c[item.profileType]}</p>
        <p>{c.claimant}: {item.claimant ? [item.claimant.name, item.claimant.surname].filter(Boolean).join(" ") || item.claimant.email : "—"} {item.claimant?.email && `(${item.claimant.email})`}</p>
        <p className="text-muted-foreground">{c.date}: {new Date(item.submittedAt || item.verifiedAt).toLocaleDateString(language)} · {c[item.status]}</p>
        {item.reason && <p>{c.reason}: {item.reason}</p>}
      </div>{item.status === "pending" && <Button data-testid={`claim-review-open-${item.id}`} variant="outline" size="sm" onClick={() => { setReason(""); setSelected(item); }}>{c.review}</Button>}
    </article>)}</div>
    <div className="flex items-center gap-3"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{c.previous}</Button><span className="text-sm">{c.page} {page}</span><Button variant="outline" size="sm" disabled={(claims.data?.items.length || 0) < 50} onClick={() => setPage(p => p + 1)}>{c.next}</Button></div>
    </CardContent>
    <Dialog open={!!selected} onOpenChange={open => !open && setSelected(null)}><DialogContent>
      <DialogHeader><DialogTitle>{c.review}</DialogTitle><DialogDescription>{selected?.profileType === "agent" ? [selected.agentName, selected.agentSurname].filter(Boolean).join(" ") : selected?.agencyName}</DialogDescription></DialogHeader>
      <div className="max-h-52 overflow-auto rounded border p-3 text-sm"><strong>{c.profile}</strong>
        {detail.isLoading && <p>{c.loading}</p>}{detail.isError && <p className="text-destructive">{c.profileError}</p>}
        {detail.data && Object.entries(detail.data.profile).filter(([, value]) => value != null && value !== "").map(([key, value]) =>
          <p key={key} className="break-words"><span className="text-muted-foreground">{key.replace(/([A-Z])/g, " $1")}: </span>{typeof value === "object" ? JSON.stringify(value) : String(value)}</p>)}
      </div>
      <label className="text-sm font-medium">{c.reason}<Textarea value={reason} onChange={e => setReason(e.target.value)} placeholder={c.reasonHint} maxLength={2000} /></label>
      <div className="flex flex-wrap gap-2"><Button disabled={review.isPending || !detail.data} onClick={() => review.mutate("approved")}>{c.approve}</Button>
        <Button variant="destructive" disabled={review.isPending || !reason.trim()} onClick={() => review.mutate("rejected")}>{c.reject}</Button>
        <Button data-testid="claim-review-close" variant="outline" onClick={() => setSelected(null)}>{c.cancel}</Button></div>
    </DialogContent></Dialog>
  </Card>;
}
