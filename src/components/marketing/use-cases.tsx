"use client";

import { FolderClosed } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TEMPLATES, type TemplateId } from "@/lib/onboarding/templates";
import { SectionHeading } from "./section-heading";

/**
 * The four starting points the onboarding chat really uses, each with a few
 * fictional messages. Labelled as examples: the plan a person approves is
 * drafted from their own mail, not copied from here.
 */
const EXAMPLES: Record<TemplateId, Array<[from: string, subject: string, folder: string]>> = {
  personal: [
    ["Brightline Air", "Your trip to Lisbon is confirmed", "Travel"],
    ["Parcel & Pine", "Receipt for order 20931", "Receipts"],
    ["City Water", "Your October bill is ready", "Bills"],
    ["Morning Letters", "This week in small design", "Newsletters"],
  ],
  creator: [
    ["Lumen Skincare", "Paid partnership for November?", "Brand Deals"],
    ["Jess Park", "Collab idea: a joint live stream", "Collabs"],
    ["Payout Team", "Your October earnings are on the way", "Payments"],
    ["Channel Support (unverified)", "Verify your channel within 24 hours", "Scams"],
  ],
  accountant: [
    ["Okafor Bakery", "Q3 receipts attached", "Clients / Okafor Bakery"],
    ["State Revenue Office", "Notice about a 2025 filing", "Tax Notices"],
    ["Riverbank", "Your September statement", "Documents"],
    ["Ledgerly", "Scheduled maintenance on Saturday", "Software"],
  ],
  business: [
    ["Harbor Studio", "Revised brief for October", "Clients / Harbor Studio"],
    ["Crate & Co. Supplies", "Invoice #5530", "Invoices"],
    ["Priya from Ops", "Offsite agenda", "Internal"],
    ["Careers inbox", "Application: Product Designer", "Recruiting"],
  ],
};

const ORDER: TemplateId[] = ["personal", "creator", "accountant", "business"];

export function UseCases() {
  return (
    <section aria-labelledby="uses-title" className="py-16 sm:py-24">
      <div className="mx-auto w-full max-w-page px-5 sm:px-8">
        <SectionHeading id="uses-title" eyebrow="Starting points" title="Shaped around the mail you actually get.">
          Mailsort starts from the closest example and adjusts it to your
          inbox. Pick one to see what that can look like.
        </SectionHeading>

        <Tabs defaultValue="personal" className="mt-10 gap-6">
          <div className="-mx-5 overflow-x-auto px-5 sm:mx-0 sm:px-0" data-scroll-x>
            <TabsList className="h-11! w-max" activateOnFocus>
              {ORDER.map((id) => (
                <TabsTrigger key={id} value={id} className="px-4 text-sm">
                  {TEMPLATES[id].label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {ORDER.map((id) => {
            const template = TEMPLATES[id];
            return (
              <TabsContent key={id} value={id} className="ms-fade-in">
                <div className="bg-card border-border shadow-card grid overflow-hidden rounded-2xl border md:grid-cols-[17rem_minmax(0,1fr)]">
                  <div className="border-border bg-background/60 border-b p-5 md:border-r md:border-b-0">
                    <p className="text-sm font-medium">{template.label}</p>
                    <p className="text-muted-foreground mt-1 text-sm text-pretty">
                      {template.blurb}
                    </p>
                    <p className="text-muted-foreground mt-5 mb-2 text-xs font-medium tracking-wide uppercase">
                      Example folders
                    </p>
                    <ul className="space-y-0.5">
                      {template.plan.folders.map((folder) => (
                        <li key={folder.path} className="flex items-center gap-2 py-1 text-sm">
                          <FolderClosed className="text-primary size-4 shrink-0" />
                          {folder.path}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="p-2 sm:p-3">
                    <p className="text-muted-foreground px-3 pt-2 pb-1 text-xs font-medium tracking-wide uppercase">
                      Example messages
                    </p>
                    <ul>
                      {EXAMPLES[id].map(([from, subject, folder]) => (
                        <li
                          key={subject}
                          className="border-border/70 flex flex-col gap-1.5 border-b px-3 py-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-4"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{from}</p>
                            <p className="text-muted-foreground truncate text-sm">{subject}</p>
                          </div>
                          <span className="bg-accent text-accent-foreground w-fit shrink-0 rounded-md px-2 py-0.5 text-xs font-medium">
                            → {folder}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </TabsContent>
            );
          })}
        </Tabs>

        <p className="text-muted-foreground mt-4 text-sm text-pretty">
          Examples with fictional senders. Your own plan is drafted from your
          mail, and you approve it before anything moves.
        </p>
      </div>
    </section>
  );
}
