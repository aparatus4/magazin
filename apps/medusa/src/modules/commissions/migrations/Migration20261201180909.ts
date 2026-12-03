import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261201180909 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "commission_event" drop constraint if exists "commission_event_payment_event_key_unique";`);
    this.addSql(`alter table if exists "commission_asset" drop constraint if exists "commission_asset_object_key_unique";`);
    this.addSql(`alter table if exists "commission_asset" drop constraint if exists "commission_asset_quarantine_key_unique";`);
    this.addSql(`alter table if exists "commission_asset" drop constraint if exists "commission_asset_staging_key_unique";`);
    this.addSql(`alter table if exists "commission_asset" drop constraint if exists "commission_asset_public_asset_id_unique";`);
    this.addSql(`create table if not exists "commission" ("id" text not null, "owner_customer_id" text not null, "status" text check ("status" in ('brief_received', 'review', 'quote_sent', 'deposit_pending', 'sculpting', 'proof_sent', 'changes_requested', 'approved', 'printing', 'finishing', 'balance_pending', 'shipped', 'cancelled')) not null, "subject_type" text not null, "style_key" text not null, "size_key" text not null, "finish_key" text not null, "plinth_key" text null, "gift_note" text null, "requested_deadline" timestamptz null, "assigned_user_id" text null, "aggregate_version" integer not null default 1, "proof_revision" integer not null default 0, "pricing_version" text null, "currency_code" text null, "total_minor" integer null, "deposit_minor" integer null, "balance_minor" integer null, "pricing_snapshot" jsonb null, "snapshot_sha256" text null, "retention_deadline" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "commission_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_deleted_at" ON "commission" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "commission_asset" ("id" text not null, "public_asset_id" text not null, "role" text check ("role" in ('source_photo', 'proof', 'final')) not null, "staging_key" text null, "quarantine_key" text null, "object_key" text null, "display_filename" text not null, "content_type" text not null, "claimed_byte_size" integer not null, "byte_size" integer null, "client_sha256_claim" text null, "sha256" text null, "state" text check ("state" in ('intent', 'uploaded', 'quarantined', 'processing', 'available', 'rejected', 'deleted', 'expired')) not null, "intent_expires_at" timestamptz null, "finalized_at" timestamptz null, "finalize_attempt_count" integer not null default 0, "sign_count" integer not null default 0, "virus_scan_state" text check ("virus_scan_state" in ('pending', 'clean', 'infected', 'error')) not null, "virus_scanner_version" text null, "virus_scan_completed_at" timestamptz null, "consent_version" text null, "consent_at" timestamptz null, "marketing_consent_version" text null, "marketing_consent_at" timestamptz null, "public_derivative_key" text null, "retention_deadline" timestamptz null, "proof_revision" integer null, "commission_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "commission_asset_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_commission_asset_public_asset_id_unique" ON "commission_asset" ("public_asset_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_commission_asset_staging_key_unique" ON "commission_asset" ("staging_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_commission_asset_quarantine_key_unique" ON "commission_asset" ("quarantine_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_commission_asset_object_key_unique" ON "commission_asset" ("object_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_asset_commission_id" ON "commission_asset" ("commission_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_asset_deleted_at" ON "commission_asset" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "commission_charge" ("id" text not null, "purpose" text check ("purpose" in ('deposit', 'balance')) not null, "status" text check ("status" in ('requires_payment', 'processing', 'authorized', 'captured', 'partially_refunded', 'refunded', 'canceled', 'expired', 'mismatch', 'mismatch_resolved')) not null, "amount_minor" integer not null, "amount_captured_minor" integer null, "currency_code" text not null, "pricing_version" text not null, "pricing_snapshot" jsonb not null, "snapshot_sha256" text not null, "payment_collection_id" text null, "payment_session_id" text null, "payment_id" text null, "provider_payment_id" text null, "commission_aggregate_version_at_creation" integer not null, "paid_at" timestamptz null, "disputed_at" timestamptz null, "payment_hold" boolean not null default false, "mismatch_resolved_at" timestamptz null, "commission_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "commission_charge_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_charge_commission_id" ON "commission_charge" ("commission_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_charge_deleted_at" ON "commission_charge" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "commission_event" ("id" text not null, "event_type" text not null, "from_status" text null, "to_status" text null, "actor_type" text check ("actor_type" in ('customer', 'user', 'system', 'worker')) not null, "actor_id" text null, "payment_event_key" text null, "public_message" text null, "private_note" text null, "aggregate_version" integer not null, "proof_revision" integer not null, "commission_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "commission_event_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_commission_event_payment_event_key_unique" ON "commission_event" ("payment_event_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_event_commission_id" ON "commission_event" ("commission_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_commission_event_deleted_at" ON "commission_event" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "commission_asset" add constraint "commission_asset_commission_id_foreign" foreign key ("commission_id") references "commission" ("id") on update cascade;`);

    this.addSql(`alter table if exists "commission_charge" add constraint "commission_charge_commission_id_foreign" foreign key ("commission_id") references "commission" ("id") on update cascade;`);

    this.addSql(`alter table if exists "commission_event" add constraint "commission_event_commission_id_foreign" foreign key ("commission_id") references "commission" ("id") on update cascade;`);

    // Supplemental indexes the generator does not emit (§9.6 "apply partial
    // unique indexes only through the Commissions custom-module migration").
    //
    // One active charge per purpose is a security property, not tidiness: two
    // live deposit charges would make "which payment paid the deposit?"
    // ambiguous. `mismatch_resolved` is excluded because that row has been
    // audited and closed, so a corrected charge must be creatable afterwards.
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_commission_charge_one_active" ON "commission_charge" ("commission_id", "purpose") WHERE "deleted_at" IS NULL AND "status" NOT IN ('canceled', 'expired', 'mismatch_resolved');`
    );
    // The 60-second reconciler scans by charge status.
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_commission_charge_status" ON "commission_charge" ("status") WHERE "deleted_at" IS NULL;`
    );
    // Customer reads are scoped by owner; the Admin board filters by status.
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_commission_owner_customer_id" ON "commission" ("owner_customer_id") WHERE "deleted_at" IS NULL;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_commission_status" ON "commission" ("status") WHERE "deleted_at" IS NULL;`
    );
    // Intent expiry sweep.
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_commission_asset_state_expiry" ON "commission_asset" ("state", "intent_expires_at") WHERE "deleted_at" IS NULL;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`DROP INDEX IF EXISTS "IDX_commission_asset_state_expiry";`);
    this.addSql(`DROP INDEX IF EXISTS "IDX_commission_status";`);
    this.addSql(`DROP INDEX IF EXISTS "IDX_commission_owner_customer_id";`);
    this.addSql(`DROP INDEX IF EXISTS "IDX_commission_charge_status";`);
    this.addSql(`DROP INDEX IF EXISTS "IDX_commission_charge_one_active";`);

    this.addSql(`alter table if exists "commission_asset" drop constraint if exists "commission_asset_commission_id_foreign";`);

    this.addSql(`alter table if exists "commission_charge" drop constraint if exists "commission_charge_commission_id_foreign";`);

    this.addSql(`alter table if exists "commission_event" drop constraint if exists "commission_event_commission_id_foreign";`);

    this.addSql(`drop table if exists "commission" cascade;`);

    this.addSql(`drop table if exists "commission_asset" cascade;`);

    this.addSql(`drop table if exists "commission_charge" cascade;`);

    this.addSql(`drop table if exists "commission_event" cascade;`);
  }

}
