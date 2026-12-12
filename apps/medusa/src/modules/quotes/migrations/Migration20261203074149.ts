import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * Staff-only audit notes (§9.7 item 2577).
 *
 * Additive and nullable: existing trails stay readable, and the customer
 * projection never selects this column.
 */
export class Migration20261203074149 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "quote_event" add column if not exists "private_note" text null;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "quote_event" drop column if exists "private_note";`
    );
  }
}
