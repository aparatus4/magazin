import { MedusaService } from "@medusajs/framework/utils"

import { Quote } from "./models/quote"
import { QuoteAnalysis } from "./models/quote-analysis"
import { QuoteAsset } from "./models/quote-asset"
import { QuoteEvent } from "./models/quote-event"

/**
 * FORMA quotes (§9.7 item 2556).
 *
 * The module owns four tables and nothing else. It never reads or writes
 * Customer, Cart, Order, Payment or File tables: cross-module access is a
 * Module Link resolved by a workflow (item 2560), and the account/order
 * authority stays in the commerce modules.
 *
 * What is deliberately *not* here yet: the state machine, the price snapshot
 * write, the upload intent/finalize transitions and the attempt counter. Each
 * of them belongs on this service — a route must never orchestrate persistence
 * — but each is defined by a workflow item (2561/2563/2564/2566) and the
 * contract it enforces, so they are added with their verifiers rather than
 * guessed ahead of them.
 */
class QuotesModuleService extends MedusaService({
  Quote,
  QuoteAsset,
  QuoteAnalysis,
  QuoteEvent,
}) {}

export default QuotesModuleService
