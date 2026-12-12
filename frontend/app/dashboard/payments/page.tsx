"use client";

import { PaymentsTable } from "@/components/app/PaymentsTable";
import { useVault } from "@/components/app/VaultContext";

export default function Payments() {
  const { payments } = useVault();
  return (
    <div className="card">
      <h3>Payments <span className="mute">made from this browser</span></h3>
      <PaymentsTable rows={payments} />
    </div>
  );
}
