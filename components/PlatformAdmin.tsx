"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@/components/AuthBoundary";
import { ButtonLink } from "@/components/Button";
import Card from "@/components/Card";
import { Icon } from "@/components/IconButton";
import { useLocale } from "@/lib/i18n";
import { effectiveGroupRole, useViewAsMember } from "@/lib/view-mode";

type PlatformAdminStatus = "checking" | "authorized" | "denied";
/**
 * `status` is what the server verified; `memberView` is true while a verified
 * platform admin views the app as a member, hiding every admin tool.
 */
const PlatformAdminContext = createContext<{ status: PlatformAdminStatus; memberView: boolean; showMenu: boolean }>({
  status: "checking", memberView: false, showMenu: false,
});

export function PlatformAdminProvider({ children }: { children: ReactNode }) {
  const { client } = useAuth();
  const pathname = usePathname();
  const [verification, setVerification] = useState<{ path: string; authorized: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    let revision = 0;
    const controller = new AbortController();
    async function verify() {
      const request = ++revision;
      try {
        const result = await client.rpc("is_platform_admin").abortSignal(controller.signal);
        if (active && request === revision) setVerification({ path: pathname, authorized: !result.error && result.data === true });
      } catch {
        if (active && request === revision) setVerification({ path: pathname, authorized: false });
      }
    }
    void verify();
    const onVisible = () => {
      if (document.visibilityState === "visible") void verify();
    };
    window.addEventListener("focus", verify);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("focus", verify);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [client, pathname]);

  const status: PlatformAdminStatus = verification?.path !== pathname ? "checking" : verification.authorized ? "authorized" : "denied";
  const [viewAsMember] = useViewAsMember();
  // Admin tools stay hidden while access is checked, so they never flash up in member view.
  // A leftover setting does nothing once the server denies platform access.
  const memberView = viewAsMember && status !== "denied";
  // The way back stays in the menu while the path is re-verified.
  const showMenu = status === "authorized" || (memberView && verification?.authorized === true);
  const value = useMemo(() => ({ status, memberView, showMenu }), [status, memberView, showMenu]);
  return <PlatformAdminContext.Provider value={value}>{children}</PlatformAdminContext.Provider>;
}

/** Whether platform admin tools apply: verified, and not viewing as a member ("denied" then). */
export function usePlatformAdminStatus(): PlatformAdminStatus {
  const { status, memberView } = useContext(PlatformAdminContext);
  return memberView ? "denied" : status;
}

/** True while a platform admin views the app as a member. */
export function useMemberView() {
  return useContext(PlatformAdminContext).memberView;
}

/** The signed-in user's own group role as the interface treats it: admins act as members in member view. */
export function useEffectiveGroupRole<Role extends string>(role: Role | null | undefined) {
  return effectiveGroupRole(role, useMemberView());
}

export function PlatformAdminBoundary({ children }: { children: ReactNode }) {
  const status = usePlatformAdminStatus();
  const { t } = useLocale();
  if (status === "checking") return <p role="status">{t("Checking access…")}</p>;
  if (status !== "authorized") return (
    <Card title={t("Access denied")}>
      <p>{t("Platform administrator access required.")}</p>
      <ButtonLink href="/dashboard">{t("Go to your groups")}</ButtonLink>
    </Card>
  );
  return children;
}

export function PlatformAdminMenu() {
  const { showMenu, memberView } = useContext(PlatformAdminContext);
  const [, setViewAsMember] = useViewAsMember();
  const { t } = useLocale();
  const pathname = usePathname();
  const root = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) root.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !root.current?.open) return;
      root.current.open = false;
      root.current.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  // The menu stays for verified platform admins in both views, so they can always switch back.
  if (!showMenu) return null;
  const close = () => { if (root.current) root.current.open = false; };
  const itemClass = "flex min-h-12 w-full cursor-pointer items-center gap-2 rounded-xl px-3 text-left text-sm font-semibold text-slate-800 hover:bg-slate-100";
  const label = t(memberView ? "Member view" : "Platform administration");
  return (
    <details ref={root} className="relative">
      <summary aria-label={label} title={label}
        className="flex min-h-12 min-w-12 cursor-pointer list-none items-center justify-center gap-2 rounded-full px-3 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <Icon name={memberView ? "view" : "admin"} className="size-5 text-indigo-700" />
        <span className="hidden text-sm font-semibold sm:inline">{label}</span>
      </summary>
      <nav aria-label={t("Platform administration")} className="absolute top-full right-0 z-40 mt-2 w-56 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
        {memberView ? (
          <button type="button" className={itemClass} onClick={() => { setViewAsMember(false); close(); }}>
            <Icon name="admin" className="size-5 shrink-0 text-indigo-700" />
            {t("Back to admin view")}
          </button>
        ) : (
          <>
            {[
              { href: "/platform/groups", label: "Groups" },
              { href: "/platform/users", label: "Users" },
            ].map(({ href, label }) => (
              <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined} onClick={close} className={itemClass}>
                {t(label)}
              </Link>
            ))}
            <button type="button" className={`${itemClass} border-t border-slate-100`} onClick={() => { setViewAsMember(true); close(); }}>
              <Icon name="view" className="size-5 shrink-0 text-indigo-700" />
              {t("View as member")}
            </button>
          </>
        )}
      </nav>
    </details>
  );
}
