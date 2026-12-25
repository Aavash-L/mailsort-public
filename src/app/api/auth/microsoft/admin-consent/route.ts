import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { recordAudit } from "@/lib/audit";

/**
 * Where Entra sends a tenant admin after they grant consent for the whole
 * organisation. Consent itself is recorded by Microsoft, not by us — this
 * exists to land the admin somewhere that explains what happens next.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const origin = request.nextUrl.origin;

  const error = params.get("error");
  if (error) {
    const url = new URL("/app/settings/team", origin);
    url.searchParams.set("consent", "denied");
    url.searchParams.set(
      "detail",
      params.get("error_description") ?? "Consent was not granted",
    );
    return NextResponse.redirect(url);
  }

  const tenant = params.get("tenant");
  const user = await getSessionUser();

  if (user && tenant) {
    await recordAudit({
      orgId: params.get("state") ?? tenant,
      actorUserId: user.id,
      actorType: "user",
      action: "microsoft.admin_consent_granted",
      targetType: "tenant",
      targetId: tenant,
      request,
    });
  }

  const url = new URL("/app/settings/team", origin);
  url.searchParams.set("consent", "granted");
  if (tenant) url.searchParams.set("tenant", tenant);
  return NextResponse.redirect(url);
}
