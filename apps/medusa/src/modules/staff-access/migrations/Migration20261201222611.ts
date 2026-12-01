import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261201222611 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "staff_role_assignment" ("id" text not null, "user_id" text not null, "role" text check ("role" in ('ops', 'artist', 'finance', 'admin')) not null, "granted_by" text not null, "grant_reason" text null, "granted_at" timestamptz not null, "revoked_at" timestamptz null, "revoked_by" text null, "revoke_reason" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "staff_role_assignment_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_role_assignment_deleted_at" ON "staff_role_assignment" ("deleted_at") WHERE deleted_at IS NULL;`);

    // The DML cannot express a filtered unique index, and this one is the rule
    // the service's idempotent grant relies on: a user may hold a role once at a
    // time, while the revoked rows stay as the audit trail.
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_staff_role_assignment_active_role" ON "staff_role_assignment" ("user_id", "role") WHERE "revoked_at" IS NULL AND "deleted_at" IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "staff_role_assignment" cascade;`);
  }

}
