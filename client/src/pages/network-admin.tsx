import { useEffect } from "react";
import { useLocation } from "wouter";
import { NetworkManagement } from "@/components/NetworkManagement";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useUser } from "@/contexts/user-context";

export default function NetworkAdminPage() {
  const { user, isLoading, logout } = useUser();
  const [, navigate] = useLocation();

  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      navigate("/iniciar-sesion");
    } else if (user.agentType !== "network_admin") {
      navigate("/");
    }
  }, [user, isLoading, navigate]);

  if (isLoading) {
    return <div className="container mx-auto space-y-6 px-4 py-24"><Skeleton className="h-12 w-64" /><Skeleton className="h-96" /></div>;
  }

  if (!user || user.agentType !== "network_admin") return null;

  return (
    <main className="min-h-screen bg-gray-50 px-4 pb-12 pt-24">
      <div className="container mx-auto mb-6 flex max-w-6xl justify-end">
        <Button variant="outline" onClick={async () => { await logout(); navigate("/"); }}>
          Cerrar sesión
        </Button>
      </div>
      <NetworkManagement networkId={user.networkId} />
    </main>
  );
}
