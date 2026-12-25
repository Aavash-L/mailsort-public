/** An address that opens the reader's mail app, not one they have to copy. */
export function EmailLink({ email }: { email: string }) {
  return (
    <a href={`mailto:${email}`} className="underline underline-offset-4">
      {email}
    </a>
  );
}
