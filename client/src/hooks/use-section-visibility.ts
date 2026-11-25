import { useQuery } from "@tanstack/react-query";
import { useUser } from "@/contexts/user-context";
import {
  DEFAULT_SECTION_VISIBILITY,
  firstVisibleSection,
  isSectionRouteVisible,
  type SectionKey,
  type SectionVisibility,
} from "@shared/section-visibility";

export const SECTION_VISIBILITY_URL = "/api/auth/section-visibility";

type SectionVisibilityResponse = {
  visibility: SectionVisibility;
  agencyId: number | null;
  agencyRole: string | null;
};

/**
 * Sections the logged-in agent may see, as configured by a Super Admin.
 * Everything is treated as visible until the settings load.
 */
export function useSectionVisibility() {
  const { user } = useUser();
  const enabled = Boolean(user && !user.isClient);

  const query = useQuery<SectionVisibilityResponse>({
    queryKey: [SECTION_VISIBILITY_URL],
    enabled,
    staleTime: 30_000,
  });

  const visibility = query.data?.visibility ?? DEFAULT_SECTION_VISIBILITY;
  const agencyId = query.data?.agencyId ?? null;
  const agencyWideClients = Boolean(agencyId && (query.data?.agencyRole === "admin" || visibility.clientSharing));

  return {
    ready: !enabled || query.isSuccess || query.isError,
    visibility,
    agencyId,
    /** True when the agent's client list should include agency colleagues' clients. */
    agencyWideClients,
    /** Client list endpoint (also used as the React Query key). */
    clientsUrl: agencyWideClients ? "/api/clients?scope=agency" : `/api/clients?agentId=${user?.id}`,
    isVisible: (key: SectionKey) => visibility[key],
    isRouteVisible: (section: string) => isSectionRouteVisible(section, visibility),
    landingSection: firstVisibleSection(visibility),
  };
}
