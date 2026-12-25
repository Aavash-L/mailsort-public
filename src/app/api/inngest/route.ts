import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { sortingFunctions } from "@/inngest/sorting";
import { backfillFunctions } from "@/inngest/backfill";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [...sortingFunctions, ...backfillFunctions],
  // INNGEST_SIGNING_KEY is read from the environment by the handler itself.
});

// A sort batch can involve twenty classifications and twenty provider calls.
export const maxDuration = 300;
