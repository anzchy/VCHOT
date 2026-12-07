// PROTOTYPE (throwaway), entry point. Plan: "three structurally different variants of the 日报/周报/月报 pages, on the
// existing /daily, /weekly and /monthly routes, switched with ?variant=A|B|C (arrow keys work too)". The question being
// answered: how should a reader see all the funding deals of a day, week or month in one place, filtered by date?
// Run with: npm run proto:reports   (read-only; no API, no database; data is a frozen snapshot, see data.ts).
import { PrototypeSwitcher, useProto } from "./shared";
import { VariantA } from "./VariantA";
import { VariantB } from "./VariantB";
import { VariantC } from "./VariantC";

export function ProtoReports() {
  const { variant, setVariant } = useProto();
  return (
    <>
      {variant === "A" && <VariantA />}
      {variant === "B" && <VariantB />}
      {variant === "C" && <VariantC />}
      <PrototypeSwitcher variant={variant} setVariant={setVariant} />
    </>
  );
}
