import { Skeleton } from "@/components/ui/skeleton";
import { AppPage } from "@/components/app-shell/page";

/** Shown only while the server is still loading real data. */
export default function Loading() {
  return (
    <AppPage>
      <div className="space-y-2" role="status" aria-label="Loading">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-72" />
      </div>
      <div className="mt-8 space-y-3">
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-16 w-full rounded-xl" />
      </div>
    </AppPage>
  );
}
