import { useQuery } from "@tanstack/react-query";
import { Menu } from "../lib/api.js";
import { MENU_POLL_MS } from "../lib/config.js";

/** Polls GET /menu. Keeps the last good data if a poll fails. */
export function useMenu(intervalMs = MENU_POLL_MS) {
  const query = useQuery({
    queryKey: ["menu"],
    queryFn: ({ signal }) => Menu.list(signal),
    refetchInterval: intervalMs,
    staleTime: intervalMs
  });
  return { data: query.data ?? null, error: query.error ?? null, loading: query.isLoading, refetch: query.refetch };
}
