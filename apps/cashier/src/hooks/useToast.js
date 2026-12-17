import { useCallback } from "react";
import { toast } from "sonner";

export function useToast(ms = 4500) {
  const show = useCallback((message, tone = "info") => {
    const options = { duration: ms };
    if (tone === "success") return toast.success(message, options);
    if (tone === "danger" || tone === "error") return toast.error(message, options);
    return toast.info(message, options);
  }, [ms]);
  return { show };
}
