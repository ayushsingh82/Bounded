"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { BuiltOn } from "@/components/BuiltOn";
import { useVault } from "@/components/app/VaultContext";
import { Icon } from "@/components/Icon";
import { Brand } from "@/components/Logo";

const NAV = [
  ["/dashboard", "Overview", "grid"],
  ["/dashboard/agent", "Agent", "chat"],
  ["/dashboard/recipients", "Recipients", "users"],
  ["/dashboard/payments", "Payments", "list"],
  ["/dashboard/market", "Marketplace", "market"],
  ["/dashboard/vault", "My vault", "key"],
  ["/dashboard/merchant", "Merchant", "gauge"],
] as const;

// Wallet code only runs in the browser.
const SidebarWallet = dynamic(() => import("@/components/app/SidebarWallet"), { ssr: false });

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { vault, error } = useVault();
  const title = NAV.find(([href]) => href === path)?.[1] ?? "Overview";
  const state = !vault ? "Connecting" : !vault.found ? "No vault" : vault.paused ? "Paused" : vault.expired ? "Expired" : "Active";
  const tone = error ? "bad" : state === "Active" ? "ok" : state === "Connecting" ? "" : "warn";

  return (
    <div className="shell">
      <aside>
        <Link className="brand" href="/" aria-label="Bounded home"><Brand /></Link>
        <nav className="side" aria-label="Dashboard">
          {NAV.map(([href, label, icon]) => (
            <Link key={href} href={href} className={path === href ? "on" : ""} aria-current={path === href ? "page" : undefined}>
              <Icon name={icon} />
              {label}
            </Link>
          ))}
        </nav>
        <SidebarWallet />
        <div className="asidenote">
          <p>The agent asks. The contract decides.</p>
          <BuiltOn white />
        </div>
      </aside>
      <div style={{ minWidth: 0 }}>
        <header className="top">
          <h1>{title}</h1>
          <div style={{ display: "flex", gap: 8 }}>
            {vault && <span className="badge">{vault.network}</span>}
            <span className={`badge ${tone}`}>{error ? "Offline" : state}</span>
          </div>
        </header>
        <main className="content">
          {error && <div className="banner">{error}</div>}
          {children}
        </main>
      </div>
    </div>
  );
}
