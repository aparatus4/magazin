import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261203213000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "review" ("id" text not null, "order_id" text not null, "line_item_id" text not null, "product_id" text null, "customer_id" text not null, "rating" integer not null check ("rating" between 1 and 5), "title" text null, "body" text not null, "status" text check ("status" in ('pending', 'published', 'rejected')) not null default 'pending', "verified" boolean not null default true, "published_at" timestamptz null, "moderated_by" text null, "moderation_reason" text null, "moderated_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "review_pkey" primary key ("id"));`
    )

    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_deleted_at" ON "review" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_product_published" ON "review" ("product_id", "published_at") WHERE "status" = 'published' AND "deleted_at" IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_customer" ON "review" ("customer_id") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_status_created" ON "review" ("status", "created_at") WHERE deleted_at IS NULL;`
    )

    // The rule the module's duplicate handling relies on: one review per order
    // line item. Quantity 3 is three pieces of one line item, not three reviews,
    // and a second submission is a coded 409 rather than a second opinion.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_review_order_line_item" ON "review" ("order_id", "line_item_id") WHERE "deleted_at" IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "review" cascade;`)
  }
}
