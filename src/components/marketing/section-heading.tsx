import { cn } from "@/lib/utils";

/** Eyebrow, headline, one short paragraph. Every homepage section opens so. */
export function SectionHeading({
  eyebrow,
  title,
  children,
  className,
  align = "left",
  id,
}: {
  eyebrow: string;
  title: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  align?: "left" | "center";
  id?: string;
}) {
  return (
    <div
      className={cn(
        "max-w-2xl",
        align === "center" && "mx-auto text-center",
        className,
      )}
    >
      <p className="text-primary mb-3 text-sm font-medium">{eyebrow}</p>
      <h2
        id={id}
        className="text-[2rem] leading-[1.1] font-semibold tracking-[-0.025em] text-balance sm:text-[2.5rem]"
      >
        {title}
      </h2>
      {children ? (
        <div className="text-muted-foreground mt-4 text-[1.0625rem] leading-relaxed text-pretty">
          {children}
        </div>
      ) : null}
    </div>
  );
}
