import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * The marketing derivative and its publication state (§9.6 item 2355, D-39).
 *
 * `preview_key` is the worker's normalized WebP — private, and present for
 * every clean asset whose fail-soft preview PUT succeeded. The other two
 * columns are publication state and only a consent-checked publish writes them;
 * before this migration `public_derivative_key` held the preview
 * unconditionally, which published photographs nobody had consented to show.
 *
 * Generated from the model, then given the one index the public gallery needs.
 */
export class Migration20261202120000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "commission_asset" add column if not exists "preview_key" text null, add column if not exists "marketing_published_at" timestamptz null, add column if not exists "marketing_display_name" text null;`);

    // The public gallery reads published rows newest-first and nothing else.
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_commission_asset_marketing_published" ON "commission_asset" ("marketing_published_at" DESC) WHERE "deleted_at" IS NULL AND "marketing_published_at" IS NOT NULL;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`DROP INDEX IF EXISTS "IDX_commission_asset_marketing_published";`);
    this.addSql(`alter table if exists "commission_asset" drop column if exists "preview_key", drop column if exists "marketing_published_at", drop column if exists "marketing_display_name";`);
  }

}
