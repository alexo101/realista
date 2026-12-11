import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLanguage } from "@/contexts/language-context";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const copy = {
  en: { button: "Archive", title: "Archive agency", description: "The agency and its listings will no longer be public. Agency access will be removed, but accounts, listings and history will be kept. There is no restore option in the interface.", prompt: "Type the agency name to confirm", cancel: "Cancel", confirm: "Archive agency", success: "Agency archived", error: "Could not archive agency" },
  es: { button: "Archivar", title: "Archivar agencia", description: "La agencia y sus propiedades dejarán de ser públicas. Se retirará el acceso a la agencia, pero se conservarán las cuentas, propiedades e historial. No hay opción de restauración en la interfaz.", prompt: "Escribe el nombre de la agencia para confirmar", cancel: "Cancelar", confirm: "Archivar agencia", success: "Agencia archivada", error: "No se pudo archivar la agencia" },
  fr: { button: "Archiver", title: "Archiver l'agence", description: "L'agence et ses annonces ne seront plus publiques. L'accès à l'agence sera supprimé, mais les comptes, annonces et historiques seront conservés. Il n'y a pas d'option de restauration dans l'interface.", prompt: "Saisissez le nom de l'agence pour confirmer", cancel: "Annuler", confirm: "Archiver l'agence", success: "Agence archivée", error: "Impossible d'archiver l'agence" },
  it: { button: "Archivia", title: "Archivia agenzia", description: "L'agenzia e i suoi annunci non saranno più pubblici. L'accesso all'agenzia sarà rimosso, ma account, annunci e cronologia saranno conservati. Non è disponibile un'opzione di ripristino nell'interfaccia.", prompt: "Digita il nome dell'agenzia per confermare", cancel: "Annulla", confirm: "Archivia agenzia", success: "Agenzia archiviata", error: "Impossibile archiviare l'agenzia" },
};

export function ArchiveAgencyAction({ agency }: { agency: { id: number; agencyName: string } }) {
  const { language } = useLanguage();
  const c = copy[language];
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const archive = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/admin/agencies/${agency.id}`, { confirmAgencyName: confirmation }),
    onSuccess: () => {
      setOpen(false);
      setConfirmation("");
      queryClient.invalidateQueries();
      toast({ title: c.success });
    },
    onError: (error: Error) => toast({ title: c.error, description: error.message, variant: "destructive" }),
  });
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{c.button}</Button>
    <Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) setConfirmation(""); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{c.title}: {agency.agencyName}</DialogTitle>
          <DialogDescription>{c.description}</DialogDescription>
        </DialogHeader>
        <label htmlFor={`confirm-agency-${agency.id}`} className="text-sm font-medium">{c.prompt}: <strong>{agency.agencyName}</strong></label>
        <Input id={`confirm-agency-${agency.id}`} value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" />
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={archive.isPending}>{c.cancel}</Button>
          <Button variant="destructive" onClick={() => archive.mutate()} disabled={confirmation !== agency.agencyName || archive.isPending}>{c.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
