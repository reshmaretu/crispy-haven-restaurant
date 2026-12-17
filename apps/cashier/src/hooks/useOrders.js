import { useQuery } from "@tanstack/react-query";
import { Orders } from "../lib/api.js";
import { POLL_MS } from "../lib/config.js";

export function useOrders(enabled = true) {
  const query = useQuery({
    queryKey: ["orders"],
    queryFn: ({ signal }) => Orders.list(signal),
    enabled,
    refetchInterval: enabled ? POLL_MS : false,
    staleTime: POLL_MS
  });
  const refresh = () => query.refetch().then((result) => Array.isArray(result.data) ? result.data : []);
  return {
    orders: enabled ? (Array.isArray(query.data) ? query.data : []) : [],
    loading: enabled ? query.isLoading : false,
    error: query.error?.message || "",
    refresh
  };
}
