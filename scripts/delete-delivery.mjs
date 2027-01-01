// TEST DATA ONLY. Permanently deletes one delivery, with all its items and labels.
// Usage: npm run db:delete-delivery -- <CODE>          shows what would be deleted
//        npm run db:delete-delivery -- <CODE> --yes    deletes it
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set.");
const code = process.argv.slice(2).find((a) => !a.startsWith("--"));
const confirmed = process.argv.includes("--yes");
if (!code) throw new Error("Give the delivery code: npm run db:delete-delivery -- <CODE>");

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  await sql.begin(async (tx) => {
    const [delivery] = await tx`select id from consumables.deliveries where code = ${code} for update`;
    if (!delivery) throw new Error(`Delivery ${code} not found. Nothing deleted.`);

    const batches = tx`select id from consumables.batches where delivery_id = ${delivery.id}`;
    const units = tx`select id from consumables.units where batch_id in (${batches})`;
    const events = tx`select id from consumables.events where batch_id in (${batches}) or unit_id in (${units})`;

    const items = await tx`
      select i.name, b.code as batch, b.quantity::float as quantity
      from consumables.batches b join consumables.item_types i on i.id = b.item_type_id
      where b.delivery_id = ${delivery.id} order by i.name`;
    console.table(items);

    const [used] = await tx`
      select
        exists (select 1 from consumables.units where batch_id in (${batches}) and state <> 'IN_STOCK')
        or exists (select 1 from consumables.events where id in (${events}) and transfer_id is not null)
        or exists (select 1 from consumables.events where unit_id in (${units}) group by unit_id having count(*) > 1)
        or exists (select 1 from consumables.transfer_items where batch_id in (${batches}) or unit_id in (${units}))
        as yes`;
    if (used.yes) throw new Error("Some of this stock has been used or moved. Nothing deleted.");

    if (!confirmed) {
      console.log("Nothing deleted. Add --yes to delete the delivery above.");
      return;
    }

    // The history table blocks deletes. The guard is off only inside this transaction.
    await tx`alter table consumables.events disable trigger events_no_update_delete`;
    await tx`delete from consumables.events where id in (${events})`;
    await tx`alter table consumables.events enable trigger events_no_update_delete`;

    // Any other record still pointing at this stock makes these fail, and everything rolls back.
    await tx`delete from consumables.units where batch_id in (${batches})`;
    await tx`delete from consumables.packs where batch_id in (${batches})`;
    await tx`delete from consumables.cartons where batch_id in (${batches})`;
    await tx`delete from consumables.batches where delivery_id = ${delivery.id}`;
    await tx`delete from consumables.deliveries where id = ${delivery.id}`;
    console.log(`Deleted delivery ${code}.`);
  });
} finally {
  await sql.end();
}
