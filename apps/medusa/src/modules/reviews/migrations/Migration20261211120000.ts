import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/**
 * Review photos (§9.8 item 6).
 *
 * The table is a child of `review` with a real foreign key: a review is never
 * hard-deleted (moderation only moves its status), so the cascade is a safety
 * net rather than a path. The unique index on `(review_id, position)` is the
 * slot rule — three photos, one per slot — and it is partial so a removed photo
 * frees its position instead of blocking a replacement.
 */
export class Migration20261211120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table if not exists "review_photo" ("id" text not null, "review_id" text not null, "key" text not null, "url" text not null, "width" integer not null, "height" integer not null, "bytes" integer not null, "content_type" text not null, "position" integer not null, "rights_confirmed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "review_photo_pkey" primary key ("id"));`
    )

    this.addSql(
      `alter table "review_photo" add constraint "review_photo_review_id_foreign" foreign key ("review_id") references "review" ("id") on update cascade on delete cascade;`
    )

    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_photo_deleted_at" ON "review_photo" ("deleted_at") WHERE deleted_at IS NULL;`
    )
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_review_photo_review" ON "review_photo" ("review_id", "position") WHERE deleted_at IS NULL;`
    )

    // One photo per slot. Quantity is three at the contract; the index is what
    // makes a concurrent double-upload a coded conflict rather than four photos.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_review_photo_review_position" ON "review_photo" ("review_id", "position") WHERE "deleted_at" IS NULL;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "review_photo" cascade;`)
  }
}
