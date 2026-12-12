import { Shell } from "@/components/app/Shell";
import { VaultProvider } from "@/components/app/VaultContext";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <VaultProvider>
      <Shell>{children}</Shell>
    </VaultProvider>
  );
}
