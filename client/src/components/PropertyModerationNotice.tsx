import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLanguage } from "@/contexts/language-context";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";

export const moderationCopy = {
  es: {
    scanning: "Comprobando contenido. El inmueble no es público todavía.",
    flagged: "Publicación retenida para revisión. Corrige el texto o las imágenes y guarda para enviarla de nuevo.",
    scan_error: "No se ha podido completar la comprobación. El inmueble sigue oculto. Inténtalo de nuevo.",
    rejected: "La publicación ha sido rechazada. Corrige el contenido y guarda para volver a enviarla.",
    approved: "La revisión ha sido aprobada.",
    retry: "Reintentar comprobación", retryError: "No se ha podido reintentar.",
    title: "Revisión de contenido", search: "Buscar por título", all: "Todos", content: "Contenido", fraud: "Reportes de fraude",
    preview: "Ver propiedad", description: "Descripción", images: "Imágenes", items: "Elementos señalados", page: "Página", previous: "Anterior", next: "Siguiente",
    approve: "Aprobar", reject: "Rechazar", total: "Resultados", reason: "Motivo de rechazo", checking: "La revisión automática ayuda a detectar contenido explícito, pero no garantiza detectar todo.",
    dismissFraud: "Descartar reportes de fraude", dismissContent: "Descartar señal de contenido",
    dismissed: "Reporte descartado", dismissFailed: "No se pudo descartar el reporte. Actualiza y vuelve a intentarlo.",
    dismissInfo: "Descartar los reportes no cambia la visibilidad del inmueble ni elimina su historial.",
    dismissContentInfo: "Descartar la señal aprueba el contenido y aplica la visibilidad elegida por el propietario.",
  },
  en: {
    scanning: "Checking content. The property is not public yet.",
    flagged: "Publication held for review. Correct the text or images and save to resubmit.",
    scan_error: "The check could not be completed. The property remains hidden. Please retry.",
    rejected: "Publication was rejected. Correct the content and save to resubmit.",
    approved: "The review was approved.",
    retry: "Retry check", retryError: "Could not retry the check.",
    title: "Content review", search: "Search by title", all: "All", content: "Content", fraud: "Fraud reports",
    preview: "View property", description: "Description", images: "Images", items: "Flagged items", page: "Page", previous: "Previous", next: "Next",
    approve: "Approve", reject: "Reject", total: "Results", reason: "Reason for rejection", checking: "Automatic checks help detect explicit content, but cannot guarantee detection.",
    dismissFraud: "Discard fraud reports", dismissContent: "Discard content flag",
    dismissed: "Report discarded", dismissFailed: "Could not discard the report. Refresh and try again.",
    dismissInfo: "Discarding these reports does not change the property's visibility or delete their history.",
    dismissContentInfo: "Discarding the content flag approves the listing and applies the owner's chosen visibility.",
  },
  fr: {
    scanning: "Vérification du contenu. Le bien n'est pas encore public.",
    flagged: "Publication mise en attente pour examen. Corrigez le texte ou les images et enregistrez pour la soumettre à nouveau.",
    scan_error: "La vérification a échoué. Le bien reste masqué. Réessayez.",
    rejected: "La publication a été refusée. Corrigez le contenu et enregistrez pour la soumettre à nouveau.",
    approved: "L'examen a été approuvé.",
    retry: "Relancer la vérification", retryError: "Impossible de réessayer.",
    title: "Examen du contenu", search: "Rechercher par titre", all: "Tout", content: "Contenu", fraud: "Signalements de fraude",
    preview: "Voir le bien", description: "Description", images: "Images", items: "Éléments signalés", page: "Page", previous: "Précédent", next: "Suivant",
    approve: "Approuver", reject: "Refuser", total: "Résultats", reason: "Motif du refus", checking: "Les contrôles automatiques aident à détecter les contenus explicites, sans garantie.",
    dismissFraud: "Écarter les signalements de fraude", dismissContent: "Écarter le signalement de contenu",
    dismissed: "Signalement écarté", dismissFailed: "Impossible d'écarter le signalement. Actualisez et réessayez.",
    dismissInfo: "Écarter ces signalements ne modifie pas la visibilité du bien et ne supprime pas leur historique.",
    dismissContentInfo: "Écarter le signalement de contenu approuve l'annonce et applique la visibilité choisie par le propriétaire.",
  },
  it: {
    scanning: "Verifica del contenuto. L'immobile non è ancora pubblico.",
    flagged: "Pubblicazione sospesa per revisione. Correggi testo o immagini e salva per inviarla di nuovo.",
    scan_error: "Verifica non riuscita. L'immobile resta nascosto. Riprova.",
    rejected: "Pubblicazione rifiutata. Correggi il contenuto e salva per inviarla di nuovo.",
    approved: "La revisione è stata approvata.",
    retry: "Riprova verifica", retryError: "Impossibile riprovare.",
    title: "Revisione contenuti", search: "Cerca per titolo", all: "Tutti", content: "Contenuti", fraud: "Segnalazioni di frode",
    preview: "Vedi immobile", description: "Descrizione", images: "Immagini", items: "Elementi segnalati", page: "Pagina", previous: "Precedente", next: "Successivo",
    approve: "Approva", reject: "Rifiuta", total: "Risultati", reason: "Motivo del rifiuto", checking: "I controlli automatici aiutano a rilevare contenuti espliciti, ma non lo garantiscono.",
    dismissFraud: "Ignora segnalazioni di frode", dismissContent: "Ignora segnalazione contenuto",
    dismissed: "Segnalazione ignorata", dismissFailed: "Impossibile ignorare la segnalazione. Aggiorna e riprova.",
    dismissInfo: "Ignorare queste segnalazioni non cambia la visibilità dell'immobile e non elimina la cronologia.",
    dismissContentInfo: "Ignorare la segnalazione approva l'annuncio e applica la visibilità scelta dal proprietario.",
  },
} as const;

type ModerationProperty = {
  uuid: string;
  moderationRevision?: string | null;
  moderationStatus?: string | null;
  moderatedBy?: number | null;
  moderationReason?: string | null;
};

export function PropertyModerationNotice({ property, compact = false }: { property: ModerationProperty; compact?: boolean }) {
  const { language } = useLanguage();
  const copy = moderationCopy[language];
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const status = property.moderationStatus;
  if (!property.moderationRevision || !status || !(status in copy) ||
      (status === "approved" && !property.moderatedBy) || status === "draft") return null;
  const message = copy[status as "scanning" | "flagged" | "scan_error" | "rejected" | "approved"];
  const retry = async () => {
    setBusy(true);
    setError(false);
    try {
      await apiRequest("POST", `/api/properties/${property.uuid}/moderation/retry`);
      await queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).includes("propert") });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`rounded-md bg-amber-50 text-amber-900 ${compact ? "p-2 text-xs" : "p-3 text-sm"}`} role="status" onClick={e => e.stopPropagation()}>
      <p>{message}</p>
      {status === "rejected" && property.moderationReason && <p className="mt-1">{property.moderationReason}</p>}
      {(status === "scan_error" || status === "scanning") && (
        <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={retry}>{copy.retry}</Button>
      )}
      {error && <p className="mt-1 text-red-700">{copy.retryError}</p>}
    </div>
  );
}
