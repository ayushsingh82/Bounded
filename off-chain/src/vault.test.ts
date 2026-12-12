import { describe, expect, it } from "vitest";

import { planSpend, type VaultDatum } from "./vault.js";

const ADA = 1_000_000n;
const now = 1_800_000_000_000;
const datum: VaultDatum = {
  owner: "0a".repeat(28),
  agent: "0b".repeat(28),
  dailyCap: 10n * ADA,
  windowDay: BigInt(Math.floor(now / 86_400_000)),
  spent: 0n,
  allowlistRoot: "00".repeat(32),
  expiry: BigInt(now + 86_400_000),
  feesDue: 250_000n,
  assetPolicy: "",
  assetName: "",
};

describe("vault fee", () => {
  it("adds 1% of each payment to the fees owed, without using the cap", () => {
    const plan = planSpend(datum, 100n * ADA, true, 10n * ADA, now);
    expect(plan).toMatchObject({ ok: true, next: { feesDue: 350_000n, spent: 10n * ADA } });
  });

  it("refuses a payment that would leave less than the fees owed", () => {
    const plan = planSpend(datum, 2n * ADA, true, 2n * ADA, now);
    expect(plan.ok).toBe(false);
  });

});
