import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

export type ThreadCursor = { activity: string; id: number };
export type Page<T> = { items: T[]; nextCursor: ThreadCursor | null };
type HistoryPage<T> = { items: T[]; nextBefore: number | null };

export function useConversationHistory<Message extends { id: number }>(id?: number) {
  const queryClient = useQueryClient();
  const queryKey = ["/api/conversations", id, "messages"];
  const [older, setOlder] = useState<{ id: number; pages: HistoryPage<Message>[] }>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderErrorId, setOlderErrorId] = useState<number>();
  const load = (before?: number): Promise<HistoryPage<Message>> =>
    apiRequest("GET", `/api/conversations/${id}/messages${before === undefined ? "" : `?before=${before}`}`);
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<HistoryPage<Message>> => {
      const previous = queryClient.getQueryData<HistoryPage<Message>>(queryKey);
      const newest = await load();
      if (!previous?.items.length) return newest;

      const known = new Set(previous.items.map(message => message.id));
      let oldestFetched = newest;
      const refreshed = [newest];
      while (oldestFetched.nextBefore !== null && !oldestFetched.items.some(message => known.has(message.id))) {
        oldestFetched = await load(oldestFetched.nextBefore);
        refreshed.unshift(oldestFetched);
      }
      const items = Array.from(new Map(
        [...previous.items, ...refreshed.flatMap(page => page.items)].map(message => [message.id, message]),
      ).values());
      return { items, nextBefore: previous.nextBefore };
    },
    enabled: id !== undefined,
    refetchInterval: 30_000,
    staleTime: 0,
  });
  const pages = older?.id === id ? older?.pages ?? [] : [];
  const latest = query.data;
  const nextBefore = (pages.length ? pages[0] : latest)?.nextBefore ?? null;
  const messages = Array.from(new Map([...pages.flatMap(page => page.items), ...latest?.items ?? []].map(row => [row.id, row])).values());
  return {
    latest, messages, nextBefore, loadingOlder, error: query.isError, olderError: id !== undefined && olderErrorId === id,
    refresh: query.refetch,
    loadOlder: async () => {
      if (id === undefined || nextBefore === null || loadingOlder) return;
      setLoadingOlder(true);
      setOlderErrorId(undefined);
      try {
        const page = await load(nextBefore);
        setOlder({ id, pages: [page, ...pages] });
      } catch {
        setOlderErrorId(id);
      } finally {
        setLoadingOlder(false);
      }
    },
  };
}
