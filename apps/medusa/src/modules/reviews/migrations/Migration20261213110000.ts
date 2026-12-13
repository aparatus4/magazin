import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * A review may name a commission (§5.3 "Review module", §9.8 item 6).
 *
 * Three changes, and the first two are what make the third honest:
 *
 * 1. `order_id` / `line_item_id` become nullable. A commission review has no
 *    order line — the commission is the object, and it is paid by two charges
 *    (deposit, balance) that are each their own order, so choosing one of them
 *    would be arbitrary and would let one piece be reviewed twice.
 * 2. `commission_id` is added, unique when set. The partial index is the rule
 *    the module's duplicate handling relies on, exactly like the order-line
 *    index beside it: one review per commission.
 * 3. A check constraint states the invariant the two indexes imply — a row
 *    names exactly one subject. Without it a bug could write a review with no
 *    subject at all, and nothing downstream (a public page, a rating band)
 *    would notice until it rendered an orphan.
 *
 * Existing rows are untouched: they all carry an order line and no commission,
 * which satisfies the constraint as written. `down()` restores the NOT NULL
 * columns only if no commission review exists, because the opposite would
 * silently delete rows the caller asked to keep.
 */
export class Migration20261213110000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "review" alter column "order_id" drop not null;`)
    this.addSql(`alter table "review" alter column "line_item_id" drop not null;`)
    this.addSql(`alter table "review" add column if not exists "commission_id" text null;`)

    // One review per commission. Partial on live rows for the same reason the
    // order-line index is: a soft-deleted review must not hold its slot forever.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_review_commission" ON "review" ("commission_id") WHERE "commission_id" IS NOT NULL AND "deleted_at" IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_commission_published" ON "review" ("commission_id", "published_at") WHERE "status" = 'published' AND "deleted_at" IS NULL;`
    )

    // Exactly one subject. `num_nonnulls` is the readable form: three columns,
    // two of them a pair, so the count is 2 for a catalogue review and 1 for a
    // commission. Postgres evaluates a check on INSERT and UPDATE only, so an
    // existing table is not rescanned.
    this.addSql(
      `alter table "review" add constraint "review_subject_check" check (num_nonnulls("order_id", "line_item_id", "commission_id") = case when "commission_id" is null then 2 else 1 end) not valid;`
    )
    // `not valid` above then validated here, so a large table does not block the
    // migration; a failure names the offending rows instead of aborting blind.
    this.addSql(`alter table "review" validate constraint "review_subject_check";`)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "review" drop constraint if exists "review_subject_check";`)
    this.addSql(`drop index if exists "IDX_review_commission_published";`)
    this.addSql(`drop index if exists "IDX_review_commission";`)
    // Refuse to strand commission reviews behind a NOT NULL column.
    this.addSql(
      `do $$ begin if exists (select 1 from "review" where "commission_id" is not null) then raise exception 'cannot revert: commission reviews exist'; end if; end $$;`
    )
    this.addSql(`alter table "review" drop column if exists "commission_id";`)
    this.addSql(`alter table "review" alter column "order_id" set not null;`)
    this.addSql(`alter table "review" alter column "line_item_id" set not null;`)
  }
}
