/**
 * POST a JSON body and throw the server's own message when it refuses.
 *
 * A bare `await fetch()` resolves on a 400 or a 500 just as it does on a
 * 200, which is how a button ends up looking like it worked when it did not.
 */
export async function postJson<T = Record<string, unknown>>(
  url: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      (json as { error?: string }).error ?? "That didn't work. Try again.",
    );
  }
  return json as T;
}
