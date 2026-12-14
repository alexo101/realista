import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLanguage } from "@/contexts/language-context";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type AccessUser = {
  id: number; name: string | null; email: string; kind: "agent" | "client"; role: string;
  agency: string | null; agencyId: number | null; agencyRole: string | null; agencyBusinessType?: string | null; network: string | null; networkId: number | null;
  status: "active" | "inactive"; hasPassword: boolean;
};

const words = {
  en: {
    change: "Change role", roleTitle: "Change access", roleDesc: "Choose the role and affiliation for this account.",
    agency: "Agency", network: "Network", choose: "Choose an option", confirm: "I understand that this may transfer administration or remove existing access.",
    warning: "An agency can have only one administrator. Choosing Agency Admin transfers administration to this user. An administrator must be replaced before their own agency access can be removed. Existing agency members cannot be moved directly to another agency here.",
    save: "Save access", cancel: "Cancel", failure: "Could not update access", success: "Access updated",
    send: "Send access email", sendTitle: "Help this user regain access", setup: "Send a password setup link to", reset: "Send a password reset link to",
    inactive: "Reactivate this account before sending an email.", ineligible: "This client account is not eligible for a password reset.",
    sendConfirm: "Send email", sent: "Email sent", sendFail: "Email could not be sent",
    history: "Action history", historyDesc: "Review recorded administrative changes. Older entries may have incomplete details.",
    actor: "Administrator email", action: "Action", target: "Entity type or ID", from: "From", to: "To", search: "Apply filters", empty: "No recorded actions found.",
    loading: "Loading…", error: "Could not load history.", previous: "Previous", next: "Next", page: "Page",
    who: "Administrator", when: "Date", what: "Action", entity: "Affected item", details: "Recorded changes", unavailable: "Not recorded",
    initial: "Before", final: "After", busy: "Working…", openHistory: "View action history",
  },
  es: {
    change: "Cambiar rol", roleTitle: "Cambiar acceso", roleDesc: "Elige el rol y la vinculación de esta cuenta.",
    agency: "Agencia", network: "Red", choose: "Selecciona una opción", confirm: "Entiendo que esto puede transferir la administración o eliminar accesos existentes.",
    warning: "Una agencia solo puede tener un administrador. Elegir Administrador de agencia transfiere la administración a este usuario. Hay que sustituir al administrador antes de eliminar su acceso. No se puede trasladar directamente un miembro a otra agencia desde aquí.",
    save: "Guardar acceso", cancel: "Cancelar", failure: "No se pudo actualizar el acceso", success: "Acceso actualizado",
    send: "Enviar email de acceso", sendTitle: "Ayudar a recuperar el acceso", setup: "Enviar enlace para configurar contraseña a", reset: "Enviar enlace para restablecer contraseña a",
    inactive: "Reactiva esta cuenta antes de enviar el email.", ineligible: "Esta cuenta de cliente no admite el restablecimiento de contraseña.",
    sendConfirm: "Enviar email", sent: "Email enviado", sendFail: "No se pudo enviar el email",
    history: "Historial de acciones", historyDesc: "Consulta los cambios administrativos registrados. Las entradas antiguas pueden estar incompletas.",
    actor: "Email del administrador", action: "Acción", target: "Tipo o ID del elemento", from: "Desde", to: "Hasta", search: "Aplicar filtros", empty: "No se encontraron acciones registradas.",
    loading: "Cargando…", error: "No se pudo cargar el historial.", previous: "Anterior", next: "Siguiente", page: "Página",
    who: "Administrador", when: "Fecha", what: "Acción", entity: "Elemento afectado", details: "Cambios registrados", unavailable: "No registrado",
    initial: "Antes", final: "Después", busy: "Procesando…", openHistory: "Ver historial de acciones",
  },
  fr: {
    change: "Changer le rôle", roleTitle: "Modifier l'accès", roleDesc: "Choisissez le rôle et l'affiliation de ce compte.",
    agency: "Agence", network: "Réseau", choose: "Choisir une option", confirm: "Je comprends que cela peut transférer l'administration ou supprimer des accès existants.",
    warning: "Une agence ne peut avoir qu'un administrateur. Choisir Administrateur d'agence transfère l'administration à cet utilisateur. Un administrateur doit être remplacé avant de retirer son accès. Un membre ne peut pas être transféré directement vers une autre agence ici.",
    save: "Enregistrer l'accès", cancel: "Annuler", failure: "Impossible de modifier l'accès", success: "Accès mis à jour",
    send: "Envoyer un email d'accès", sendTitle: "Aider à récupérer l'accès", setup: "Envoyer un lien de création de mot de passe à", reset: "Envoyer un lien de réinitialisation à",
    inactive: "Réactivez ce compte avant d'envoyer un email.", ineligible: "Ce compte client ne peut pas réinitialiser son mot de passe.",
    sendConfirm: "Envoyer l'email", sent: "Email envoyé", sendFail: "Impossible d'envoyer l'email",
    history: "Historique des actions", historyDesc: "Consultez les changements administratifs enregistrés. Les anciennes entrées peuvent être incomplètes.",
    actor: "Email de l'administrateur", action: "Action", target: "Type ou ID de l'élément", from: "Du", to: "Au", search: "Appliquer les filtres", empty: "Aucune action enregistrée.",
    loading: "Chargement…", error: "Impossible de charger l'historique.", previous: "Précédent", next: "Suivant", page: "Page",
    who: "Administrateur", when: "Date", what: "Action", entity: "Élément concerné", details: "Changements enregistrés", unavailable: "Non enregistré",
    initial: "Avant", final: "Après", busy: "Traitement…", openHistory: "Voir l'historique",
  },
  it: {
    change: "Cambia ruolo", roleTitle: "Modifica accesso", roleDesc: "Scegli il ruolo e l'associazione di questo account.",
    agency: "Agenzia", network: "Rete", choose: "Scegli un'opzione", confirm: "Comprendo che questa modifica può trasferire l'amministrazione o rimuovere accessi esistenti.",
    warning: "Un'agenzia può avere un solo amministratore. Scegliendo Amministratore agenzia si trasferisce l'amministrazione a questo utente. Un amministratore deve essere sostituito prima di rimuovere il suo accesso. Non è possibile trasferire direttamente un membro a un'altra agenzia da qui.",
    save: "Salva accesso", cancel: "Annulla", failure: "Impossibile aggiornare l'accesso", success: "Accesso aggiornato",
    send: "Invia email di accesso", sendTitle: "Aiuta a recuperare l'accesso", setup: "Invia un link per impostare la password a", reset: "Invia un link per reimpostare la password a",
    inactive: "Riattiva l'account prima di inviare l'email.", ineligible: "Questo account cliente non può reimpostare la password.",
    sendConfirm: "Invia email", sent: "Email inviata", sendFail: "Impossibile inviare l'email",
    history: "Cronologia azioni", historyDesc: "Consulta le modifiche amministrative registrate. Le voci precedenti possono essere incomplete.",
    actor: "Email amministratore", action: "Azione", target: "Tipo o ID elemento", from: "Dal", to: "Al", search: "Applica filtri", empty: "Nessuna azione registrata.",
    loading: "Caricamento…", error: "Impossibile caricare la cronologia.", previous: "Precedente", next: "Successivo", page: "Pagina",
    who: "Amministratore", when: "Data", what: "Azione", entity: "Elemento interessato", details: "Modifiche registrate", unavailable: "Non registrato",
    initial: "Prima", final: "Dopo", busy: "Elaborazione…", openHistory: "Vedi cronologia",
  },
} as const;

const roleKeys: Record<string, string> = {
  independent: "superAdmin.roles.independent", agency_member: "superAdmin.roles.agencyMember",
  agency_admin: "superAdmin.roles.agencyAdmin", network_admin: "superAdmin.roles.networkAdmin",
  super_admin: "superAdmin.roles.superAdmin",
};

const actionNames: Record<string, Record<"en" | "es" | "fr" | "it", string>> = {
  agency_archived: { en: "Archived agency", es: "Archivó una agencia", fr: "Agence archivée", it: "Agenzia archiviata" },
  user_role_update: { en: "Changed account access", es: "Cambió el acceso de una cuenta", fr: "Accès d'un compte modifié", it: "Accesso di un account modificato" },
  user_status_update: { en: "Changed account status", es: "Cambió el estado de una cuenta", fr: "Statut d'un compte modifié", it: "Stato di un account modificato" },
  account_recovery_email: { en: "Sent an access email", es: "Envió un email de acceso", fr: "Email d'accès envoyé", it: "Email di accesso inviata" },
  professional_provision: { en: "Created professional access", es: "Creó acceso profesional", fr: "Accès professionnel créé", it: "Accesso professionale creato" },
  professional_welcome_resent: { en: "Resent a welcome email", es: "Reenvió un email de bienvenida", fr: "Email de bienvenue renvoyé", it: "Email di benvenuto inviata di nuovo" },
  section_visibility_update: { en: "Changed section visibility", es: "Cambió la visibilidad de secciones", fr: "Visibilité des sections modifiée", it: "Visibilità delle sezioni modificata" },
  listing_moderation_update: { en: "Reviewed a property", es: "Revisó una propiedad", fr: "Bien examiné", it: "Immobile esaminato" },
  property_fraud_reports_dismissed: { en: "Discarded fraud reports", es: "Descartó reportes de fraude", fr: "Signalements de fraude écartés", it: "Segnalazioni di frode ignorate" },
  property_scan_retried: { en: "Retried a property scan", es: "Reintentó una comprobación", fr: "Vérification d'un bien relancée", it: "Verifica di un immobile ripetuta" },
  agency_admin_transferred: { en: "Transferred agency administration", es: "Transfirió la administración de agencia", fr: "Administration de l'agence transférée", it: "Amministrazione agenzia trasferita" },
};

export function UserAccessActions({ user, onChanged }: { user: AccessUser; onChanged: () => void }) {
  const { language, t } = useLanguage();
  const c = words[language];
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [role, setRole] = useState(user.role === "agent" ? "independent" : user.role);
  const [agencyId, setAgencyId] = useState(user.agencyId ? String(user.agencyId) : "");
  const [networkId, setNetworkId] = useState(user.networkId ? String(user.networkId) : "");
  const [confirmed, setConfirmed] = useState(false);
  const affiliations = useQuery<{ agencies: {id: number; name: string}[]; networks: {id: number; name: string}[] }>({
    queryKey: ["/api/super-admin/affiliations"], queryFn: () => apiRequest("GET", "/api/super-admin/affiliations"), enabled: editing,
  });
  const change = useMutation({
    mutationFn: () => apiRequest("PATCH", `/api/super-admin/users/${user.id}/role`, {
      role, confirmChange: confirmed,
      ...(role === "agency_admin" || role === "agency_member" ? { agencyId: Number(agencyId) } : {}),
      ...(role === "network_admin" ? { networkId: Number(networkId) } : {}),
    }),
    onSuccess: () => { setEditing(false); onChanged(); toast({ title: c.success }); },
    onError: (error: Error) => toast({ title: c.failure, description: error.message, variant: "destructive" }),
  });
  const recovery = useMutation({
    mutationFn: () => apiRequest("POST", `/api/super-admin/users/${user.kind}/${user.id}/recovery`, { language }),
    onSuccess: () => { setRecovering(false); toast({ title: c.sent }); },
    onError: (error: Error) => toast({ title: c.sendFail, description: error.message, variant: "destructive" }),
  });
  const needAgency = role === "agency_member" || role === "agency_admin";
  const needNetwork = role === "network_admin";
  return <>
    <div className="flex flex-wrap justify-end gap-2">
      {user.kind === "agent" && <Button variant="outline" size="sm" onClick={() => { setRole(user.role === "agent" ? "independent" : user.role); setConfirmed(false); setEditing(true); }}>{c.change}</Button>}
      <Button variant="outline" size="sm" onClick={() => setRecovering(true)}>{c.send}</Button>
    </div>
    <Dialog open={editing} onOpenChange={setEditing}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{c.roleTitle}: {user.name || user.email}</DialogTitle><DialogDescription>{c.roleDesc}</DialogDescription></DialogHeader>
        <Select value={role} onValueChange={setRole}><SelectTrigger aria-label={t("superAdmin.table.role")}><SelectValue /></SelectTrigger><SelectContent>
          {Object.entries(roleKeys).map(([key, value]) => <SelectItem key={key} value={key}>{t(value)}</SelectItem>)}
        </SelectContent></Select>
        {affiliations.isError && <p className="text-sm text-destructive">{c.error}</p>}
        {needAgency && <Select value={agencyId} onValueChange={setAgencyId}><SelectTrigger aria-label={c.agency}><SelectValue placeholder={c.choose} /></SelectTrigger><SelectContent>{affiliations.data?.agencies.map(a => <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>)}</SelectContent></Select>}
        {needNetwork && <Select value={networkId} onValueChange={setNetworkId}><SelectTrigger aria-label={c.network}><SelectValue placeholder={c.choose} /></SelectTrigger><SelectContent>{affiliations.data?.networks.map(n => <SelectItem key={n.id} value={String(n.id)}>{n.name}</SelectItem>)}</SelectContent></Select>}
        <p className="text-sm text-muted-foreground">{c.warning}</p>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{c.confirm}</label>
        <Button disabled={!confirmed || change.isPending || (needAgency && !agencyId) || (needNetwork && !networkId)} onClick={() => change.mutate()}>{change.isPending ? c.busy : c.save}</Button>
      </DialogContent>
    </Dialog>
    <Dialog open={recovering} onOpenChange={setRecovering}>
      <DialogContent><DialogHeader><DialogTitle>{c.sendTitle}</DialogTitle><DialogDescription>{user.hasPassword ? c.reset : c.setup} <strong>{user.email}</strong>.</DialogDescription></DialogHeader>
        {user.status !== "active" && <p className="text-sm text-destructive">{c.inactive}</p>}
        {user.kind === "client" && !user.hasPassword && <p className="text-sm text-destructive">{c.ineligible}</p>}
        <Button disabled={recovery.isPending || user.status !== "active" || (user.kind === "client" && !user.hasPassword)} onClick={() => recovery.mutate()}>{recovery.isPending ? c.busy : c.sendConfirm}</Button>
      </DialogContent>
    </Dialog>
  </>;
}

type HistoryEntry = { id: number; actorEmail: string | null; action: string; targetType: string; targetId: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; createdAt: string };
export function ActionHistory() {
  const { language, t } = useLanguage(); const c = words[language];
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState({ actor: "", action: "", target: "", from: "", to: "" });
  const [filters, setFilters] = useState(fields); const [page, setPage] = useState(1);
  const params = new URLSearchParams({ ...filters, page: String(page) });
  const history = useQuery<{ items: HistoryEntry[]; total: number }>({
    queryKey: ["/api/super-admin/action-history", params.toString()], queryFn: () => apiRequest("GET", `/api/super-admin/action-history?${params}`), enabled: open,
  });
  const fieldNames: Record<string, string> = {
    agentType: t("superAdmin.table.role"), role: t("superAdmin.table.role"), agencyRole: t("superAdmin.table.role"),
    agencyId: c.agency, networkId: c.network, isActive: t("superAdmin.table.status"),
    moderationStatus: t("superAdmin.table.moderationStatus"), totalReports: c.entity, reviewedReports: c.details,
    previousAgencyAdminId: c.agency, emailSent: c.send, delivery: c.send, changes: c.details, sectionVisibility: c.details,
  };
  const yesNo = { en: ["No", "Yes"], es: ["No", "Sí"], fr: ["Non", "Oui"], it: ["No", "Sì"] }[language];
  const formatValue = (value: unknown): string => {
    if (typeof value === "boolean") return yesNo[value ? 1 : 0];
    if (value === null || value === undefined) return c.unavailable;
    if (typeof value === "object") return Object.entries(value as Record<string, unknown>)
      .map(([key, flag]) => `${t(`superAdmin.visibility.sections.${key}`)}: ${formatValue(flag)}`).join(", ");
    if (typeof value === "string" && roleKeys[value]) return t(roleKeys[value]);
    return String(value);
  };
  const format = (value: Record<string, unknown> | null) => value && Object.keys(value).length
    ? Object.entries(value).map(([key, item]) => `${fieldNames[key] || key}: ${formatValue(item)}`).join(" · ")
    : c.unavailable;
  return <>
    <Button variant="outline" onClick={() => setOpen(true)}>{c.openHistory}</Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
      <DialogHeader><DialogTitle>{c.history}</DialogTitle><DialogDescription>{c.historyDesc}</DialogDescription></DialogHeader>
      <form className="grid grid-cols-1 sm:grid-cols-3 gap-2" onSubmit={e => { e.preventDefault(); setPage(1); setFilters(fields); }}>
        {(["actor", "action", "target", "from", "to"] as const).map(key => <label key={key} className="text-sm">{c[key]}<Input type={key === "from" || key === "to" ? "date" : "text"} value={fields[key]} onChange={e => setFields({ ...fields, [key]: e.target.value })} /></label>)}
        <Button type="submit" className="self-end">{c.search}</Button>
      </form>
      {history.isLoading && <p>{c.loading}</p>}{history.isError && <p className="text-destructive">{c.error}</p>}
      {history.data?.items.length === 0 && <p className="text-muted-foreground">{c.empty}</p>}
      <div className="space-y-3">{history.data?.items.map(item => <article className="rounded border p-3 text-sm space-y-1" key={item.id}>
        <p><strong>{c.when}:</strong> {new Date(item.createdAt).toLocaleString(language)} · <strong>{c.who}:</strong> {item.actorEmail || c.unavailable}</p>
        <p><strong>{c.what}:</strong> {actionNames[item.action]?.[language] || item.action.replaceAll("_", " ")} · <strong>{c.entity}:</strong> {item.targetType} {item.targetId || c.unavailable}</p>
        <details><summary>{c.details}</summary><p className="break-all">{c.initial}: {format(item.before)}</p><p className="break-all">{c.final}: {format(item.after)}</p></details>
      </article>)}</div>
      <div className="flex items-center justify-between"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{c.previous}</Button><span>{c.page} {page}</span><Button variant="outline" size="sm" disabled={page * 20 >= (history.data?.total || 0)} onClick={() => setPage(p => p + 1)}>{c.next}</Button></div>
    </DialogContent></Dialog>
  </>;
}
