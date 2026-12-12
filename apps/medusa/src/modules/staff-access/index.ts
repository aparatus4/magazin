import { Module } from "@medusajs/framework/utils"

import StaffAccessModuleService from "./service"

export const STAFF_ACCESS_MODULE = "staff_access"

/**
 * FORMA staff access: the ops | artist | finance | admin role grants that decide
 * what a signed-in Admin user may do (§8.7.3 G12, D-29).
 *
 * This module owns one table and nothing else. It never reads the User module or
 * a commission: the caller passes the authenticated user id, and the commission
 * module keeps deciding which role may take which transition. `authenticate`
 * proves identity; only a row here proves authority.
 */
export default Module(STAFF_ACCESS_MODULE, {
  service: StaffAccessModuleService,
})
