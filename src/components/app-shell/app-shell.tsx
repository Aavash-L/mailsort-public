"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Check,
  ChevronsUpDown,
  CreditCard,
  Inbox,
  LifeBuoy,
  LogOut,
  Menu,
  ShieldCheck,
  User,
  Users,
  X,
} from "lucide-react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Logo } from "@/components/logo";
import { Avatar } from "@/components/settings/profile-settings";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/theme";

export interface ShellWorkspace {
  id: string;
  name: string;
  role: string;
  personal: boolean;
}

export interface ShellUser {
  name: string;
  email: string;
  avatarUrl: string | null;
  planName: string;
}

/** Routes that act on one workspace and read it from `?org=`. */
const ORG_SCOPED = ["/app/settings/team", "/app/settings/billing"];

const NAV = [
  { href: "/app", label: "Mailboxes", icon: Inbox, exact: false, scoped: false },
  { href: "/app/settings/team", label: "Team", icon: Users, exact: true, scoped: true },
  { href: "/app/settings/billing", label: "Billing", icon: CreditCard, exact: true, scoped: true },
];

/**
 * The signed-in frame: a quiet sidebar on desktop, a compact bar and drawer
 * on a phone. Nothing here fetches; the layout hands it what it needs.
 */
export function AppShell({
  user,
  workspaces,
  children,
  currentPath,
}: {
  user: ShellUser;
  workspaces: ShellWorkspace[];
  children: React.ReactNode;
  /** Previews and tests only: which route the navigation should mark. */
  currentPath?: string;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  // Navigating closes the drawer, including in-page changes of `?org=`.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setOpen(false);
  }

  return (
    <div className="bg-background min-h-dvh lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
      <div className="border-border bg-card/60 hidden border-r lg:block">
        <aside aria-label="Application" className="sticky top-0 flex h-dvh flex-col">
          <SidebarContents user={user} workspaces={workspaces} currentPath={currentPath} />
        </aside>
      </div>

      {/* Phone and tablet bar */}
      <header className="border-border bg-card/95 sticky top-0 z-40 flex h-14 items-center gap-3 border-b px-4 backdrop-blur-md lg:hidden">
        <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
          <DialogPrimitive.Trigger
            aria-label="Open navigation"
            className="hover:bg-muted focus-visible:ring-ring/40 -ml-1.5 grid size-9 place-items-center rounded-lg transition-colors duration-150 outline-none focus-visible:ring-3"
          >
            <Menu className="size-5" />
          </DialogPrimitive.Trigger>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
            <DialogPrimitive.Popup
              aria-label="Navigation"
              className="bg-card border-border fixed inset-y-0 left-0 z-50 flex w-[17rem] max-w-[85vw] flex-col border-r shadow-xl transition-transform duration-[220ms] ease-calm outline-none data-[ending-style]:-translate-x-full data-[starting-style]:-translate-x-full"
            >
              <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
              <DialogPrimitive.Close
                aria-label="Close navigation"
                className="hover:bg-muted focus-visible:ring-ring/40 absolute top-3 right-3 grid size-8 place-items-center rounded-lg outline-none focus-visible:ring-3"
              >
                <X className="size-4" />
              </DialogPrimitive.Close>
              <SidebarContents user={user} workspaces={workspaces} currentPath={currentPath} />
            </DialogPrimitive.Popup>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>

        <Link href="/app" className="flex items-center gap-2 text-[0.9375rem] font-semibold tracking-tight">
          <Logo className="size-6" />
          {BRAND.name}
        </Link>

        <div className="ml-auto">
          <AccountMenu user={user} compact />
        </div>
      </header>

      <div className="min-w-0">{children}</div>
    </div>
  );
}

function SidebarContents({
  user,
  workspaces,
  currentPath,
}: {
  user: ShellUser;
  workspaces: ShellWorkspace[];
  currentPath?: string;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="px-4 pt-4 pb-3">
        <Link
          href="/app"
          className="flex w-fit items-center gap-2 rounded-md text-[0.9375rem] font-semibold tracking-tight"
        >
          <Logo className="size-6" />
          {BRAND.name}
        </Link>
      </div>

      <div className="px-3">
        <Suspense fallback={<WorkspaceButton name={workspaces[0]?.name ?? ""} detail="" />}>
          <WorkspaceSwitcher workspaces={workspaces} />
        </Suspense>
      </div>

      <Suspense fallback={<NavList orgParam={null} currentPath={currentPath} />}>
        <NavWithOrg currentPath={currentPath} />
      </Suspense>

      <div className="mt-auto space-y-1 px-3 pb-3">
        <nav aria-label="Help and legal" className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 px-2 pb-2 text-xs">
          <Link href="/help" className="hover:text-foreground inline-flex items-center gap-1 rounded-sm transition-colors duration-150">
            <LifeBuoy className="size-3.5" />
            Help
          </Link>
          <Link href="/privacy" className="hover:text-foreground rounded-sm transition-colors duration-150">
            Privacy
          </Link>
          <Link href="/terms" className="hover:text-foreground rounded-sm transition-colors duration-150">
            Terms
          </Link>
        </nav>
        <div className="px-1 pb-2">
          <ThemeToggle showLabels className="w-full" />
        </div>
        <div className="border-border border-t pt-2">
          <AccountMenu user={user} />
        </div>
      </div>
    </div>
  );
}

function NavWithOrg({ currentPath }: { currentPath?: string }) {
  const params = useSearchParams();
  return <NavList orgParam={params.get("org")} currentPath={currentPath} />;
}

function NavList({ orgParam, currentPath }: { orgParam: string | null; currentPath?: string }) {
  const routerPath = usePathname();
  const pathname = currentPath ?? routerPath;
  const isActive = (href: string, exact: boolean) =>
    href === "/app"
      ? pathname === "/app" || pathname.startsWith("/app/mailbox") || pathname.startsWith("/app/onboarding")
      : exact
        ? pathname === href
        : pathname.startsWith(href);

  return (
    <nav aria-label="Main" className="mt-4 px-3">
      <ul className="space-y-0.5">
        {NAV.map(({ href, label, icon: Icon, exact, scoped }) => {
          const active = isActive(href, exact);
          const target = scoped && orgParam ? `${href}?org=${orgParam}` : href;
          return (
            <li key={href}>
              <Link
                href={target}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors duration-150 outline-none",
                  "focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--card)]",
                  active
                    ? "bg-accent text-accent-foreground font-medium"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function WorkspaceButton({ name, detail, ...props }: { name: string; detail: string } & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className="hover:bg-muted focus-visible:ring-ring/40 flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 outline-none focus-visible:ring-3"
    >
      <span
        aria-hidden="true"
        className="bg-primary text-primary-foreground grid size-7 shrink-0 place-items-center rounded-md text-xs font-semibold"
      >
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        {detail ? <span className="text-muted-foreground block truncate text-xs">{detail}</span> : null}
      </span>
      <ChevronsUpDown className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
    </button>
  );
}

/**
 * Workspaces are chosen per page with `?org=`, which Team and Billing already
 * honour. Mailboxes lists every mailbox you can reach, so choosing a
 * workspace from there opens that workspace's Team page.
 */
function WorkspaceSwitcher({ workspaces }: { workspaces: ShellWorkspace[] }) {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const requested = params.get("org");
  const current =
    workspaces.find((w) => w.id === requested) ?? workspaces[0] ?? null;
  if (!current) return null;

  const detail = `${current.personal ? "Personal" : "Team"} · ${titleCase(current.role)}`;
  const scoped = ORG_SCOPED.includes(pathname);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <WorkspaceButton
            name={current.name}
            detail={detail}
            aria-label={`Workspace: ${current.name}. Switch workspace`}
          />
        }
      />
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuGroup>
        <DropdownMenuLabel className="text-muted-foreground text-xs">Workspaces</DropdownMenuLabel>
        {workspaces.map((w) => (
          <DropdownMenuItem
            key={w.id}
            onClick={() =>
              router.push(`${scoped ? pathname : "/app/settings/team"}?org=${w.id}`)
            }
          >
            <Check className={cn("size-4", w.id === current.id ? "" : "invisible")} />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{w.name}</span>
              <span className="text-muted-foreground block text-xs">
                {w.personal ? "Personal" : "Team"} · {titleCase(w.role)}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
        </DropdownMenuGroup>
        {workspaces.length === 1 ? (
          <p className="text-muted-foreground px-2 py-1.5 text-xs text-pretty">
            This is your only workspace. Team workspaces are created from Team.
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const titleCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function AccountMenu({ user, compact = false }: { user: ShellUser; compact?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label="Account menu"
            className={cn(
              "hover:bg-muted focus-visible:ring-ring/40 flex items-center gap-2.5 rounded-lg text-left transition-colors duration-150 outline-none focus-visible:ring-3",
              compact ? "p-1" : "w-full px-2 py-1.5",
            )}
          >
            <Avatar name={user.name} url={user.avatarUrl} size="size-7" />
            {compact ? null : (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{user.name}</span>
                  <span className="text-muted-foreground block truncate text-xs">{user.planName} plan</span>
                </span>
                <ChevronsUpDown className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
              </>
            )}
          </button>
        }
      />
      <DropdownMenuContent align={compact ? "end" : "start"} side={compact ? "bottom" : "top"} className="w-60">
        <div className="px-2 py-1.5">
          <p className="truncate text-sm font-medium">{user.name}</p>
          <p className="text-muted-foreground truncate text-xs">{user.email}</p>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href="/app/settings/profile" />}>
          <User className="size-4" />
          Profile
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/app/settings/data" />}>
          <ShieldCheck className="size-4" />
          Data and privacy
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* A POST, so no link prefetch or scanner can sign someone out. */}
        <DropdownMenuItem
          render={
            <form action="/api/auth/signout" method="post">
              <button type="submit" className="flex w-full items-center gap-2 text-left">
                <LogOut className="size-4" />
                Sign out
              </button>
            </form>
          }
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
