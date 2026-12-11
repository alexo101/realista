import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
 * Fail closed while settings load or when the server cannot check access.
 */
export function useSectionVisibility() {
  const { user } = useUser();
  const queryClient = useQueryClient();
  const previous = useRef<string | null>(null);
  const enabled = Boolean(user && !user.isClient);

  const query = useQuery<SectionVisibilityResponse>({
    queryKey: [SECTION_VISIBILITY_URL],
    enabled,
    staleTime: 0,
    refetchInterval: 5_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const hidden = Object.fromEntries(
    Object.keys(DEFAULT_SECTION_VISIBILITY).map((key) => [key, false]),
  ) as SectionVisibility;
  const visibility = enabled && (!query.data || query.isError) ? hidden : query.data?.visibility ?? DEFAULT_SECTION_VISIBILITY;
  const agencyId = query.data?.agencyId ?? null;
  const agencyWideClients = Boolean(agencyId && visibility.clientSharing);

  const visibilityKey = JSON.stringify(visibility);
  useEffect(() => {
    if (!enabled) {
      previous.current = null;
      return;
    }
    if (previous.current !== null && previous.current !== visibilityKey) {
      // Do not reuse private data fetched under earlier permissions.
      queryClient.removeQueries({ predicate: ({ queryKey }) => {
        const first = String(queryKey[0] ?? "");
        return first.startsWith("/api/clients") || first.startsWith("/api/agents") ||
          first.startsWith("/api/conversations") || first.startsWith("/api/reviews") ||
          first.startsWith("/api/work-sessions") || first.startsWith("/api/absence-") ||
          first.startsWith("/api/incidents") ||
          (first.startsWith("/api/properties") && queryKey.length > 1);
      } });
    }
    previous.current = visibilityKey;
  }, [enabled, queryClient, visibilityKey]);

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
