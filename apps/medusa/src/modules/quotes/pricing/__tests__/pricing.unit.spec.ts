import {
  applyQuoteMoneyFormula,
  calculateQuotePrice,
  quotePriceDrift,
  verifyQuoteSnapshot,
} from "../calculate-price"
import {
  QUOTE_PRICING_BOOK_ENV,
  clearQuotePricingBookCache,
  deriveMachineRateMinorPerSecond,
  deriveMaterialRateMinorPerCm3,
  findRulesByVersion,
  loadQuotePricingBook,
  resolveActiveRules,
} from "../rules"
import {
  QuotePricingBookSchema,
  QuotePricingRulesSchema,
  type QuotePricingRules,
} from "../rules.schema"
import type { QuoteProcessCapability } from "@forma/contracts/quote"
import { MONEY_CASES } from "./fixtures/money-cases"

/**
 * The pricing engine (§9.7 item 2577).
 *
 * These pin the two placements the owner's questionnaire decides (setup once
 * per order, minimum on the order), the markup conversion, the unit conversions
 * the owner never performs, and — just as important — every refusal: a book
 * that cannot answer a question must decline rather than approximate.
 *
 * The numbers below are test data. None of them is a rate the studio charges;
 * the real book is `QUOTE_PRICING_RULES_JSON`, and it is empty today.
 */

const PROCESS: QuoteProcessCapability = {
  key: "fdm",
  label: "FDM",
  extensions: ["stl", "obj", "3mf"],
  build_envelope_mm: { x_mm: 250, y_mm: 210, z_mm: 210 },
  max_triangles: 750_000,
  materials: [
    {
      key: "pla",
      label: "PLA",
      finishes: [{ key: "mat", label: "Mat" }],
    },
  ],
  infill_percent: { min: 10, max: 100 },
  layer_height_mm: { min: 0.08, max: 0.32 },
  turnaround_business_days: 5,
}

function rules(overrides: Partial<QuotePricingRules> = {}): QuotePricingRules {
  return QuotePricingRulesSchema.parse({
    schema_version: 1,
    pricing_version: "test.2026-01",
    currency_code: "ron",
    effective_from: "2026-01-01T00:00:00.000Z",
    effective_to: null,
    setup_minor: 500,
    postprocess_minor: 200,
    minimum_minor: 0,
    margin_bps: 13_000,
    max_quantity: 10,
    processes: [
      {
        process_key: "fdm",
        machine_rate_minor_per_hour: 3600,
        estimator: {
          estimator: "linear_v1",
          machine_seconds_per_cm3: 0.5,
          infill_reference_percent: 100,
          layer_height_reference_mm: 0.2,
        },
        materials: [
          {
            material_key: "pla",
            price_minor_per_kilogram: 12_000,
            density_g_per_cm3: 1.24,
          },
        ],
      },
    ],
    ...overrides,
  })
}

function price(
  overrides: Partial<Parameters<typeof calculateQuotePrice>[0]> = {},
  ruleOverrides: Partial<QuotePricingRules> = {},
) {
  return calculateQuotePrice(
    {
      currency_code: "ron",
      quantity: 2,
      process: PROCESS,
      material_key: "pla",
      infill_percent: null,
      layer_height_mm: null,
      volume_mm3: 100_000,
      bounds_mm: { x: 100, y: 100, z: 100 },
      ...overrides,
    },
    rules(ruleOverrides),
  )
}

describe("unit conversions the owner never performs", () => {
  it("turns lei per hour into minor units per second without rounding early", () => {
    const process = rules().processes[0]!
    // 3,600 bani/hour is exactly 1 bani/second.
    expect(deriveMachineRateMinorPerSecond(process).toNumber()).toBe(1)
    // 3,000 bani/hour is 0.8333…, and rounding it to 1 would overprice by a fifth.
    expect(
      deriveMachineRateMinorPerSecond({
        ...process,
        machine_rate_minor_per_hour: 3000,
      }).toNumber(),
    ).toBeCloseTo(3000 / 3600, 12)
  })

  it("turns lei per kilogram plus density into minor units per cm³", () => {
    const material = rules().processes[0]!.materials[0]!
    // 12,000 bani/kg ÷ 1,000 × 1.24 g/cm³ = 14.88 bani/cm³.
    expect(deriveMaterialRateMinorPerCm3(material).toNumber()).toBeCloseTo(14.88, 10)
  })
})

describe("applyQuoteMoneyFormula", () => {
  it.each(MONEY_CASES)("$name", ({ input, expected }) => {
    // The components the formula consumes are the two ceilings plus the fixed
    // fees — exactly what the engine passes and the board computes.
    const material_minor = Math.ceil(
      input.volume_cm3 * input.material_rate_minor_per_cm3,
    )
    const machine_minor = Math.ceil(
      input.machine_seconds * input.machine_rate_minor_per_second,
    )
    expect(material_minor).toBe(expected.material_minor)
    expect(machine_minor).toBe(expected.machine_minor)

    const money = applyQuoteMoneyFormula({
      setup_minor: input.setup_minor,
      material_minor,
      machine_minor,
      postprocess_minor: input.postprocess_minor,
      minimum_minor: input.minimum_minor,
      margin_bps: input.margin_bps,
      quantity: input.quantity,
    })
    expect(money.unit_minor).toBe(expected.unit_minor)
    expect(money.total_minor).toBe(expected.total_minor)
    expect(money.minimum_applied).toBe(expected.minimum_applied)
  })
})

describe("calculateQuotePrice", () => {
  it("prices a valid model and snapshots every input", () => {
    const result = price()
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const { snapshot } = result
    expect(snapshot.schema_version).toBe(1)
    expect(snapshot.pricing_version).toBe("test.2026-01")
    expect(snapshot.currency_code).toBe("ron")
    expect(snapshot.quantity).toBe(2)
    expect(snapshot.volume_cm3).toBe(100)
    expect(snapshot.machine_seconds).toBe(50)
    expect(snapshot.material_rate_minor_per_cm3).toBeCloseTo(14.88, 10)
    expect(snapshot.machine_rate_minor_per_second).toBe(1)
    expect(snapshot.material_minor).toBe(1488)
    expect(snapshot.machine_minor).toBe(50)
    expect(snapshot.postprocess_minor).toBe(200)
    expect(snapshot.setup_minor).toBe(500)
    expect(snapshot.margin_bps).toBe(13_000)
    expect(snapshot.rounding).toBe("ceil_each_component_then_total")
    // (1,488 material + 50 machine + 200 post-processing) × 1.3 = 2,259.4 → 2,260
    // per piece, plus one 500 setup fee for the two-piece order.
    expect(snapshot.unit_minor).toBe(2260)
    expect(snapshot.total_minor).toBe(5020)
    expect(result.minimum_applied).toBe(false)
  })

  it("stays a price the contract accepts", () => {
    const result = price()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(verifyQuoteSnapshot(result.snapshot)).toBe(true)
  })

  it("scales machine time by infill against the process reference", () => {
    const full = price({ infill_percent: 100 })
    const half = price({ infill_percent: 50 })
    expect(full.ok && half.ok).toBe(true)
    if (!full.ok || !half.ok) return
    expect(full.machine_seconds).toBe(50)
    expect(half.machine_seconds).toBe(25)
  })

  it("scales machine time by layer height against the process reference", () => {
    const reference = price({ layer_height_mm: 0.2 })
    const thin = price({ layer_height_mm: 0.1 })
    expect(reference.ok && thin.ok).toBe(true)
    if (!reference.ok || !thin.ok) return
    expect(reference.machine_seconds).toBe(50)
    expect(thin.machine_seconds).toBe(100)
  })

  it("refuses a knob it has no reference for instead of guessing", () => {
    const noInfillReference = rules()
    noInfillReference.processes[0]!.estimator.infill_reference_percent = null
    const result = calculateQuotePrice(
      {
        currency_code: "ron",
        quantity: 1,
        process: PROCESS,
        material_key: "pla",
        infill_percent: 20,
        layer_height_mm: null,
        volume_mm3: 100_000,
        bounds_mm: { x: 100, y: 100, z: 100 },
      },
      noInfillReference,
    )
    expect(result).toEqual({ ok: false, code: "ESTIMATOR_INCOMPLETE" })
  })

  const refusals: Array<
    [
      name: string,
      inputOverrides: Partial<Parameters<typeof calculateQuotePrice>[0]>,
      ruleOverrides: Partial<QuotePricingRules>,
      code: string,
    ]
  > = [
    ["a model larger than the envelope", { bounds_mm: { x: 300, y: 100, z: 100 } }, {}, "BUILD_ENVELOPE_EXCEEDED"],
    ["a model with no measured bounds", { bounds_mm: null }, {}, "BUILD_ENVELOPE_EXCEEDED"],
    ["a zero volume", { volume_mm3: 0 }, {}, "INVALID_GEOMETRY"],
    ["a quantity above the rule ceiling", { quantity: 11 }, {}, "QUANTITY_OUT_OF_RANGE"],
    ["a quantity that is not a whole number", { quantity: 1.5 }, {}, "QUANTITY_OUT_OF_RANGE"],
    ["a currency the book does not price", { currency_code: "eur" }, {}, "RULES_CURRENCY_MISMATCH"],
    ["an unpriced material", { material_key: "petg" }, {}, "MATERIAL_NOT_PRICED"],
    ["an unpriced process", { process: { ...PROCESS, key: "sls" } }, {}, "PROCESS_NOT_PRICED"],
    [
      "a book whose rates are all zero",
      {},
      {
        setup_minor: 0,
        postprocess_minor: 0,
        margin_bps: 0,
        processes: [
          {
            process_key: "fdm",
            machine_rate_minor_per_hour: 0,
            estimator: {
              estimator: "linear_v1",
              machine_seconds_per_cm3: 0.5,
              infill_reference_percent: null,
              layer_height_reference_mm: null,
            },
            materials: [
              {
                material_key: "pla",
                price_minor_per_kilogram: 0,
                density_g_per_cm3: 1.24,
              },
            ],
          },
        ],
      },
      "ZERO_PRICE",
    ],
  ]

  it.each(refusals)("refuses %s", (_name, inputOverrides, ruleOverrides, code) => {
    const result = price(inputOverrides, ruleOverrides)
    expect(result).toEqual({ ok: false, code })
  })
})

describe("verifyQuoteSnapshot", () => {
  it("catches a total that was edited by hand", () => {
    const result = price()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(verifyQuoteSnapshot({ ...result.snapshot, total_minor: 1 })).toBe(false)
    expect(verifyQuoteSnapshot({ ...result.snapshot, unit_minor: 1 })).toBe(false)
    expect(verifyQuoteSnapshot({ ...result.snapshot, material_minor: 1 })).toBe(false)
  })

  it("refuses the old per-piece-setup arithmetic", () => {
    const result = price()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // What the board used to compute: setup inside the per-piece base.
    const legacyUnit = Math.ceil(((1488 + 50 + 200 + 500) * 13_000) / 10_000)
    expect(
      verifyQuoteSnapshot({
        ...result.snapshot,
        unit_minor: legacyUnit,
        total_minor: legacyUnit * 2,
      }),
    ).toBe(false)
  })
})

describe("quotePriceDrift", () => {
  const priced = () => {
    const result = price()
    if (!result.ok) throw new Error("fixture did not price")
    return result.snapshot
  }
  const claim = {
    process_key: "fdm",
    material_key: "pla",
    infill_percent: null,
    layer_height_mm: null,
  }

  it("reproduces the accepted price exactly, including a non-round volume", () => {
    // 123.456 cm³ is not representable exactly as a double; the engine prices
    // the snapshot's own number, so the recomputation must still be bit-equal
    // or every legitimate checkout would risk a false refusal.
    const result = calculateQuotePrice(
      {
        currency_code: "ron",
        quantity: 3,
        process: PROCESS,
        material_key: "pla",
        infill_percent: null,
        layer_height_mm: 0.2,
        volume_mm3: 123_456,
        bounds_mm: { x: 100, y: 100, z: 100 },
      },
      rules(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(quotePriceDrift(result.snapshot, claim, rules())).toBeNull()
  })

  it("reports drift when a rate is edited under the same version", () => {
    const snapshot = priced()
    const edited = rules()
    edited.processes[0]!.materials[0]!.price_minor_per_kilogram = 13_000
    expect(quotePriceDrift(snapshot, claim, edited)).toBe("PRICE_DRIFT")
  })

  it("reports drift when the machine rate is edited under the same version", () => {
    const snapshot = priced()
    const edited = rules()
    edited.processes[0]!.machine_rate_minor_per_hour = 7200
    expect(quotePriceDrift(snapshot, claim, edited)).toBe("PRICE_DRIFT")
  })

  it("reports drift when a fee the owner changed reaches the total", () => {
    const snapshot = priced()
    for (const field of ["setup_minor", "postprocess_minor", "margin_bps"] as const) {
      const edited = rules()
      edited[field] = edited[field] + 1
      expect(quotePriceDrift(snapshot, claim, edited)).toBe("PRICE_DRIFT")
    }
  })

  it("reports drift when the estimator changed under the same version", () => {
    const snapshot = priced()
    const edited = rules()
    edited.processes[0]!.estimator.machine_seconds_per_cm3 = 0.6
    expect(quotePriceDrift(snapshot, claim, edited)).toBe("PRICE_DRIFT")
  })

  it("refuses a book that cannot price the quote at all", () => {
    const snapshot = priced()
    const edited = rules()
    edited.processes[0]!.materials = [
      { material_key: "petg", price_minor_per_kilogram: 1, density_g_per_cm3: 1 },
    ]
    expect(quotePriceDrift(snapshot, claim, edited)).toBe("MATERIAL_NOT_PRICED")
  })

  it("finds nothing for a version the book no longer carries", () => {
    const book = QuotePricingBookSchema.parse({
      schema_version: 1,
      rules: [{ ...rules(), pricing_version: "test.2026-01" }],
    })
    expect(findRulesByVersion(book, "test.2026-01")?.pricing_version).toBe(
      "test.2026-01",
    )
    expect(findRulesByVersion(book, "test.2026-99")).toBeNull()
  })
})

describe("the price book", () => {
  it("reports an absent book without inventing one", () => {
    clearQuotePricingBookCache()
    expect(loadQuotePricingBook({})).toEqual({
      ok: false,
      code: "PRICING_RULES_NOT_CONFIGURED",
      detail: null,
    })
  })

  it("refuses a document that is not JSON, and never echoes it", () => {
    clearQuotePricingBookCache()
    const load = loadQuotePricingBook({ [QUOTE_PRICING_BOOK_ENV]: "{nope" })
    expect(load.ok).toBe(false)
    if (load.ok) return
    expect(load.code).toBe("PRICING_RULES_INVALID")
    expect(load.detail).toBe("not json")
  })

  it("refuses a book that lists the same version twice", () => {
    const document = {
      schema_version: 1,
      rules: [rules(), rules()],
    }
    const parsed = QuotePricingBookSchema.safeParse(document)
    expect(parsed.success).toBe(false)
  })

  it("loads a valid book and remembers it by its raw text", () => {
    clearQuotePricingBookCache()
    const raw = JSON.stringify({
      schema_version: 1,
      rules: [{ ...rules() }],
    })
    const first = loadQuotePricingBook({ [QUOTE_PRICING_BOOK_ENV]: raw })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.book.rules[0]!.pricing_version).toBe("test.2026-01")

    const second = loadQuotePricingBook({ [QUOTE_PRICING_BOOK_ENV]: raw })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.book).toBe(first.book)
  })

  it("resolves the version in force and nothing outside its window", () => {
    const book = QuotePricingBookSchema.parse({
      schema_version: 1,
      rules: [
        {
          ...rules(),
          pricing_version: "test.2026-01",
          effective_from: "2026-01-01T00:00:00.000Z",
          effective_to: "2026-06-01T00:00:00.000Z",
        },
        {
          ...rules(),
          pricing_version: "test.2026-06",
          effective_from: "2026-06-01T00:00:00.000Z",
          effective_to: null,
        },
      ],
    })

    expect(resolveActiveRules(book, new Date("2026-03-01T00:00:00Z"))?.pricing_version).toBe(
      "test.2026-01",
    )
    expect(resolveActiveRules(book, new Date("2026-06-01T00:00:00Z"))?.pricing_version).toBe(
      "test.2026-06",
    )
    expect(resolveActiveRules(book, new Date("2025-12-31T00:00:00Z"))).toBeNull()
    expect(findRulesByVersion(book, "test.2026-01")?.effective_to).toBe(
      "2026-06-01T00:00:00.000Z",
    )
  })

  it("refuses overlapping windows, which would price one model two ways", () => {
    const document = {
      schema_version: 1,
      rules: [
        {
          ...rules(),
          pricing_version: "test.a",
          effective_from: "2026-01-01T00:00:00.000Z",
          effective_to: "2026-07-01T00:00:00.000Z",
        },
        {
          ...rules(),
          pricing_version: "test.b",
          effective_from: "2026-06-01T00:00:00.000Z",
          effective_to: null,
        },
      ],
    }
    expect(QuotePricingBookSchema.safeParse(document).success).toBe(false)
  })

  it("keeps a margin outside the contract's ceiling from ever loading", () => {
    expect(() => rules({ margin_bps: 100_001 })).toThrow()
    expect(() => rules({ margin_bps: 100_000 })).not.toThrow()
  })
})
