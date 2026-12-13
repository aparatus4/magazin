import { Module } from "@medusajs/framework/utils"

import CommissionsModuleService from "./service"

export const COMMISSIONS_MODULE = "commissions"

/**
 * FORMA commissions: portrait briefs, their private assets, the append-only
 * event trail and the deposit/balance charges.
 *
 * This module persists only its own tables. It never touches Customer, Cart,
 * Order, Payment or File tables directly — cross-module access goes through
 * Module Links and workflows (§9.6).
 */
export default Module(COMMISSIONS_MODULE, {
  service: CommissionsModuleService,
})
