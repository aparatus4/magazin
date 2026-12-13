import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * A rejected model frees its revision slot.
 *
 * `IDX_quote_asset_live_revision` was created with `state NOT IN ('deleted',
 * 'expired', 'abandoned')`, but the service's own "was a live model already
 * finalized for this revision?" filter in `createUploadIntent` lists four
 * states — `abandoned`, `expired`, `deleted`, `rejected` — and only advances
 * `quote.spec_revision` when that filter is true. So a customer whose model
 * the parser refused got a new asset row on the revision the rejected row still
 * occupied, and the insert died on this unique index instead of starting a
 * replacement. The two lists must agree; §8.7.4 V6 names `rejected` for the
 * same reason.
 *
 * `state` is `text` with a check constraint rather than a native enum (a Medusa
 * DML enum value may not begin with a digit), so the predicate is the only
 * place the slot rule lives.
 */
export class Migration20261213140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`DROP INDEX IF EXISTS "IDX_quote_asset_live_revision";`);
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_asset_live_revision" ON "quote_asset" ("quote_id", "spec_revision") WHERE "deleted_at" IS NULL AND "state" NOT IN ('rejected', 'deleted', 'expired', 'abandoned');`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`DROP INDEX IF EXISTS "IDX_quote_asset_live_revision";`);
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_asset_live_revision" ON "quote_asset" ("quote_id", "spec_revision") WHERE "deleted_at" IS NULL AND "state" NOT IN ('deleted', 'expired', 'abandoned');`
    );
  }
}
