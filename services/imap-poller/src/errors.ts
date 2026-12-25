import { ProviderError } from "@/lib/providers/errors";

/**
 * Why a login failed, in terms a person can act on. The connect form shows a
 * different sentence for each, because "wrong password" and "your account is
 * locked" call for completely different next steps.
 */
export type LoginFailure =
  | "wrong_password"
  | "imap_disabled"
  | "account_locked"
  | "unreachable"
  | "server_error";

/** Transport-level failures: nothing the user did, worth another attempt. */
const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "ETIMEOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "NoConnection",
  "EConnectionClosed",
  "ClosedAfterConnectTLS",
  "ClosedAfterConnectText",
]);

interface ImapErrorShape {
  code?: string;
  authenticationFailed?: boolean;
  serverResponseCode?: string;
  responseStatus?: string;
  responseText?: string;
  response?: unknown;
  message?: string;
  throttleReset?: number;
}

function shape(error: unknown): ImapErrorShape {
  return error && typeof error === "object" ? (error as ImapErrorShape) : {};
}

/** Server text, when there is any. Used only to classify, never logged. */
function serverText(error: ImapErrorShape): string {
  const response = typeof error.response === "string" ? error.response : "";
  return [error.responseText, response, error.message].filter(Boolean).join(" ");
}

export function isNetworkError(error: unknown): boolean {
  const e = shape(error);
  return Boolean(e.code && NETWORK_CODES.has(e.code));
}

/**
 * Classifies a failed LOGIN.
 *
 * Yahoo, AOL and friends do not use response codes consistently, so this
 * reads the code first and falls back to the words. Order matters: a locked
 * account can come back as AUTHENTICATIONFAILED with an explanatory sentence,
 * and that sentence is the more useful signal.
 */
export function classifyLoginFailure(error: unknown): LoginFailure {
  const e = shape(error);
  if (isNetworkError(error)) return "unreachable";

  const code = (e.serverResponseCode ?? "").toUpperCase();
  const text = serverText(e).toLowerCase();

  if (
    /locked|suspend|disabled account|account (is )?(disabled|blocked)|web ?browser|web login|verify your account|unusual activity/.test(
      text,
    )
  ) {
    return "account_locked";
  }

  if (
    /imap (access )?(is )?(disabled|not enabled|not allowed)|enable imap|imap.*turned off|not enabled for imap/.test(
      text,
    ) ||
    code === "AUTHORIZATIONFAILED" ||
    code === "NOPERM"
  ) {
    return "imap_disabled";
  }

  if (e.authenticationFailed || code === "AUTHENTICATIONFAILED") {
    // UNAVAILABLE is the server saying "not now", not "not you".
    if (code === "UNAVAILABLE") return "server_error";
    return "wrong_password";
  }

  return "server_error";
}

/** Login failures that mean the stored password will never work as it is. */
export function isCredentialFailure(reason: LoginFailure): boolean {
  return reason === "wrong_password" || reason === "imap_disabled" || reason === "account_locked";
}

export function loginFailureMessage(reason: LoginFailure, provider = "Your provider"): string {
  switch (reason) {
    case "wrong_password":
      return `${provider} didn't accept that app password. Check the address, and paste the app password itself rather than your normal password.`;
    case "imap_disabled":
      return `${provider} has IMAP access turned off for this account, so Mailsort can't reach it. Turn IMAP on in your mail settings, then try again.`;
    case "account_locked":
      return `${provider} is blocking sign-ins to this account right now. Sign in on the web, clear any security prompt, then try again.`;
    case "unreachable":
      return "We couldn't reach the mail server. This is usually brief, so try again in a minute.";
    case "server_error":
      return "The mail server had a problem signing in. Nothing is wrong with your details, so try again in a minute.";
  }
}

/** Maps any IMAP failure onto the vocabulary the rest of Mailsort speaks. */
export function toProviderError(error: unknown, context: string): ProviderError {
  if (error instanceof ProviderError) return error;
  const e = shape(error);

  if (e.authenticationFailed) {
    const reason = classifyLoginFailure(error);
    if (isCredentialFailure(reason)) {
      return new ProviderError("auth_expired", loginFailureMessage(reason), {
        providerCode: reason,
      });
    }
    return new ProviderError(
      reason === "unreachable" ? "network" : "server_error",
      loginFailureMessage(reason),
      { providerCode: reason },
    );
  }

  if (isNetworkError(error)) {
    return new ProviderError("network", `Lost the connection to the mail server while ${context}`, {
      providerCode: e.code,
    });
  }

  if (e.code === "ETHROTTLE") {
    return new ProviderError("rate_limited", "The mail server asked us to slow down", {
      retryAfterMs: e.throttleReset,
      providerCode: e.code,
    });
  }

  const code = (e.serverResponseCode ?? "").toUpperCase();
  if (code === "NONEXISTENT" || code === "TRYCREATE") {
    return new ProviderError("not_found", `That folder no longer exists (${context})`, {
      providerCode: code,
    });
  }
  if (code === "ALREADYEXISTS") {
    return new ProviderError("conflict", `That folder already exists (${context})`, {
      providerCode: code,
    });
  }
  if (code === "LIMIT" || code === "INUSE" || code === "UNAVAILABLE" || code === "SERVERBUG") {
    return new ProviderError("server_error", `The mail server is busy (${context})`, {
      providerCode: code,
    });
  }
  if (e.responseStatus === "NO" || e.responseStatus === "BAD") {
    return new ProviderError("invalid_request", `The mail server refused ${context}`, {
      providerCode: code || e.responseStatus,
    });
  }

  return new ProviderError("unknown", `Unexpected mail server error while ${context}`, {
    providerCode: e.code,
  });
}
