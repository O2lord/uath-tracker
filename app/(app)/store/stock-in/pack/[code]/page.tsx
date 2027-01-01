import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission } from "@/server/auth/session";
import { maySeeLabel } from "@/server/services/location-guard.service";
import { getPackView } from "@/server/services/containment.service";
import {
  monoChipClass,
  pageSubtitleClass,
  pageTitleClass,
  panelClass,
} from "@/components/ui/styles";
import { LabelButtons } from "../../LabelButtons";
import { containmentWords } from "@/lib/pack-size";
import { BackLink, Detail, PrintedTag, ShowingNote } from "../../ContainmentBits";
import { BottlePicker } from "../../BottlePicker";
import { bottleHref } from "../../../stock/BottleLink";

export const metadata = { title: "Pack" };

/** One pack or roll: where it came from, and the bottles in it (each links to its own history). */
export default async function PackPage({ params }: { params: Promise<{ code: string }> }) {
  const session = await requirePermission("view_stock_in");
  const { code } = await params;
  const pack = await getPackView(code);
  if (!pack || !(await maySeeLabel(session, { pack: code }))) notFound();

  const words = containmentWords(pack);
  const noun = words.Pack;
  const hasBottles = pack.totalBottles > 0;
  // Bottles already sent out on a transfer are struck through and cannot be printed.
  const bottles = pack.bottles.map((b) => ({ ...b, href: bottleHref(b.serial, session.role) }));
  // Up one level: the carton it came in, or the batch when it was received with no carton.
  const backHref = pack.cartonCode ? `/store/stock-in/carton/${pack.cartonCode}` : `/store/stock-in/${pack.batchCode}`;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <BackLink href={backHref} />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <h1 className={`${pageTitleClass} font-mono`}>{pack.code}</h1>
          <LabelButtons pack={pack.code} only="pack" label={`Open ${noun.toLowerCase()} label PDF`} single />
        </div>
        <p className={pageSubtitleClass}>
          {pack.itemName}. {words.amount(pack.piecesPerPack)}.
          {words.pack === "bottle"
            ? " Scan this bottle to send it."
            : ` Scan this ${words.pack} to send all of it, or pieces from it.`}
        </p>
      </div>

      <section className={`${panelClass} grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3`}>
        <Detail label="Item">{pack.itemName}</Detail>
        <Detail label="Carton">
          {pack.cartonCode ? (
            <Link href={`/store/stock-in/carton/${pack.cartonCode}`} className={`${monoChipClass} underline`}>
              {pack.cartonCode}
            </Link>
          ) : (
            "Not in a carton"
          )}
        </Detail>
        <Detail label="Batch">
          <Link href={`/store/stock-in/${pack.batchCode}`} className={`${monoChipClass} underline`}>
            {pack.batchCode}
          </Link>
        </Detail>
        <Detail label="Delivery">
          {pack.deliveryCode ? (
            <Link href={`/store/stock-in/delivery/${pack.deliveryCode}`} className={`${monoChipClass} underline`}>
              {pack.deliveryCode}
            </Link>
          ) : (
            "-"
          )}
        </Detail>
        <Detail label="Received into">{pack.locationName}</Detail>
        <Detail label="Batch number and expiry">
          {pack.lotNo ?? "-"} / {pack.expiryDate ?? "-"}
        </Detail>
        <Detail label={`${noun} label`}>
          <PrintedTag printedAt={pack.labelPrintedAt} />
        </Detail>
      </section>

      {hasBottles ? (
        <section className={`${panelClass} flex flex-col gap-4`}>
          <BottlePicker
            title={`Bottles in this ${noun.toLowerCase()}`}
            total={pack.totalBottles}
            bottles={bottles}
            allQuery={`pack=${encodeURIComponent(pack.code)}&only=bottles`}
          />
          <ShowingNote shown={pack.bottles.length} total={pack.totalBottles} noun="bottles" />
        </section>
      ) : (
        <section className={panelClass}>
          <h2 className="mb-1 text-[17px] font-semibold">{words.pack === "bottle" ? "One labelled bottle" : "Counted by the piece"}</h2>
        </section>
      )}
    </div>
  );
}
