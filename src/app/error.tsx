"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app]", error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-6">
      <div className="space-y-2">
        <h1 className="text-xl font-semibold tracking-tight">
          Something went wrong
        </h1>
        <p className="text-muted-foreground text-sm text-pretty">
          No mail was moved. Your mailbox is exactly as you left it.
          {error.digest ? (
            <>
              {" "}
              <span className="font-mono text-xs">{error.digest}</span>
            </>
          ) : null}
        </p>
      </div>
      <div>
        <Button onClick={reset}>Try again</Button>
      </div>
    </main>
  );
}
