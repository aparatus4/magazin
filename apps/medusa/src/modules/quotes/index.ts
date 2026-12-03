import { Module } from "@medusajs/framework/utils"

import QuotesModuleService from "./service"

export const QUOTES_MODULE = "quotes"

/**
 * FORMA quotes: the instant/manned quote aggregate — the quote, its uploaded
 * model files, the validated parser results and the append-only event trail
 * (§9.7).
 *
 * This module persists only its own tables. It never touches Customer, Cart,
 * Order, Payment or File tables directly — those relationships are Module
 * Links, and only workflows traverse them.
 */
export default Module(QUOTES_MODULE, {
  service: QuotesModuleService,
})
