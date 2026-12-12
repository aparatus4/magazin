import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203054230 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "quote" add column if not exists "idempotency_key" text null;`);
    this.addSql(
      `create unique index if not exists "IDX_quote_owner_idempotency" on "quote" ("owner_customer_id", "idempotency_key") where "idempotency_key" is not null and "deleted_at" is null;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_quote_owner_idempotency";`);
    this.addSql(`alter table if exists "quote" drop column if exists "idempotency_key";`);
  }

}
