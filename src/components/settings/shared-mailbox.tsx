"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/**
 * Connecting a shared mailbox — info@, billing@ — to an org rather than to one
 * person, so it keeps working when that person leaves.
 */
export function SharedMailboxConnect({ orgId }: { orgId: string }) {
  const [address, setAddress] = useState("");

  const params = new URLSearchParams({
    intent: "connect",
    redirectTo: "/app",
    orgId,
    shared: "true",
  });
  if (address.trim()) params.set("sharedAddress", address.trim());

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Shared mailbox</CardTitle>
        <CardDescription>
          Connect info@ or billing@ to the team instead of to one person. You
          need delegated access to it in Microsoft 365, and your tenant admin
          may need to approve {" "}
          <Link href="/api/auth/microsoft/admin-consent" className="underline">
            organisation-wide consent
          </Link>
          .
        </CardDescription>
      </CardHeader>
      <CardContent className="flex gap-2">
        <Input
          type="email"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="billing@acme.com"
        />
        <Button
          nativeButton={false}
          disabled={!address.includes("@")}
          render={<Link href={`/api/auth/microsoft/start?${params}`} />}
        >
          Connect
        </Button>
      </CardContent>
    </Card>
  );
}
