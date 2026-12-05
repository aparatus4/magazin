import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules, ProductStatus } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow,
  createCollectionsWorkflow,
  createInventoryLevelsWorkflow,
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  createShippingOptionsWorkflow,
  createShippingProfilesWorkflow,
  createStockLocationsWorkflow,
  createTaxRegionsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  linkSalesChannelsToStockLocationWorkflow,
  updateRegionsWorkflow,
  updateProductsWorkflow,
  updateShippingOptionsWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"

import catalogData from "../data/catalog.json"
import categoriesData from "../data/categories.json"
import collectionsData from "../data/collections.json"
import { validateSeedData } from "../data/schema"
import { toMedusaAmount } from "@forma/contracts/money"
import {
  COMMISSION_CHARGE_MINIMUM_MINOR,
  COMMISSION_CHARGE_PRODUCT_HANDLE,
  COMMISSION_CHARGE_SALES_CHANNEL_NAME,
  COMMISSION_CHARGE_VARIANT_SKU,
} from "../lib/commissions/charge-checkout"
import {
  CUSTOM_PRINT_MINIMUM_MINOR,
  CUSTOM_PRINT_PRODUCT_HANDLE,
  CUSTOM_PRINT_VARIANT_SKU,
  QUOTE_SALES_CHANNEL_NAME,
} from "../lib/quotes/products"

/**
 * FORMA seed data.
 *
 * Idempotent: every entity is looked up by a stable natural key before it is
 * created, so the script can be re-run after a partial failure. Prices are
 * provisional development values (see the "Product price migration to RON"
 * decision in PLAN.md) and must be replaced before launch.
 */

const STORE_NAME = "FORMA"
const SALES_CHANNEL_NAME = "FORMA Storefront"
const REGION_NAME = "Romania"
const CURRENCY_CODE = "ron"
const VAT_RATE = 21
const VAT_CODE = "RO-VAT-21"
const VAT_NAME = "Romanian standard VAT"
const STOCK_LOCATION_NAME = "FORMA Studio"
const FULFILLMENT_SET_NAME = "FORMA Romania delivery"
const SHIPPING_PROFILE_NAME = "FORMA default shipping profile"
const SHIPPING_OPTION_NAME = "Standard delivery (Romania)"
/**
 * 25.00 RON. FORMA's own data is in bani; Medusa prices are major units, so the
 * value is converted where it is written (PLAN.md §11 D-73). Seeding 2500 here
 * made standard delivery 2,500 RON.
 */
const SHIPPING_AMOUNT_MINOR = 2500
const PUBLISHABLE_KEY_TITLE = "FORMA Storefront"
const ASSET_BASE_URL = (process.env.PUBLIC_ASSET_BASE_URL ?? "http://localhost:3000").replace(
  /\/+$/,
  "",
)

const assetUrl = (path: string) => `${ASSET_BASE_URL}${path}`

/**
 * JSONB round-trips do not preserve key order, so compare metadata
 * canonically before writing it back.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    return `{${entries.join(",")}}`
  }

  return JSON.stringify(value)
}

export default async function seedFormaData({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const link = container.resolve(ContainerRegistrationKeys.LINK)

  const storeService = container.resolve(Modules.STORE)
  const salesChannelService = container.resolve(Modules.SALES_CHANNEL)
  const regionService = container.resolve(Modules.REGION)
  const taxService = container.resolve(Modules.TAX)
  const stockLocationService = container.resolve(Modules.STOCK_LOCATION)
  const fulfillmentService = container.resolve(Modules.FULFILLMENT)
  const productService = container.resolve(Modules.PRODUCT)
  const inventoryService = container.resolve(Modules.INVENTORY)
  const paymentService = container.resolve(Modules.PAYMENT)
  const pricingService = container.resolve(Modules.PRICING)

  const seed = validateSeedData({
    categories: categoriesData,
    collections: collectionsData,
    products: catalogData,
  })

  logger.info("FORMA seed: validated catalogue data.")

  const [store] = await storeService.listStores()
  if (!store) {
    throw new Error("No Medusa store found. Run `medusa db:migrate` before seeding.")
  }

  // --- Sales channel -------------------------------------------------------
  let [salesChannel] = await salesChannelService.listSalesChannels({
    name: SALES_CHANNEL_NAME,
  })

  if (!salesChannel) {
    const { result } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          {
            name: SALES_CHANNEL_NAME,
            description: "FORMA storefront (Romania)",
          },
        ],
      },
    })
    salesChannel = result[0]
    logger.info(`FORMA seed: created sales channel ${salesChannel.id}.`)
  }

  // --- Region --------------------------------------------------------------
  const paymentProviders = await paymentService.listPaymentProviders({})
  const providerIds = paymentProviders
    .map((provider) => provider.id)
    .filter((id) => id === "pp_system_default" || id.startsWith("pp_stripe_"))

  if (!providerIds.includes("pp_system_default")) {
    throw new Error("The Medusa system payment provider is not registered.")
  }

  let [region] = await regionService.listRegions({ name: REGION_NAME })

  if (!region) {
    const { result } = await createRegionsWorkflow(container).run({
      input: {
        regions: [
          {
            name: REGION_NAME,
            currency_code: CURRENCY_CODE,
            countries: ["ro"],
            payment_providers: providerIds,
            is_tax_inclusive: true,
            automatic_taxes: true,
          },
        ],
      },
    })
    region = result[0]
    logger.info(`FORMA seed: created region ${region.id} (${providerIds.join(", ")}).`)
  } else {
    await updateRegionsWorkflow(container).run({
      input: {
        selector: { id: region.id },
        update: {
          payment_providers: providerIds,
          is_tax_inclusive: true,
          automatic_taxes: true,
        },
      },
    })
  }

  // --- Tax region ----------------------------------------------------------
  let [taxRegion] = await taxService.listTaxRegions({ country_code: "ro" })

  if (!taxRegion) {
    const { result } = await createTaxRegionsWorkflow(container).run({
      input: [
        {
          country_code: "ro",
          provider_id: "tp_system",
          default_tax_rate: {
            rate: VAT_RATE,
            code: VAT_CODE,
            name: VAT_NAME,
          },
        },
      ],
    })
    taxRegion = result[0]
    logger.info(`FORMA seed: created Romanian tax region at ${VAT_RATE}% (provisional).`)
  }

  // --- Tax-inclusive currency preference -----------------------------------
  // Adding a currency to the store auto-creates a currency preference with
  // `is_tax_inclusive: false`. Currency-level product prices use that
  // preference (the region preference only wins for region-priced records),
  // so the RON preference must be flipped for VAT-inclusive display.
  const currencyPreferences = await pricingService.listPricePreferences({
    attribute: "currency_code",
    value: CURRENCY_CODE,
  })

  if (currencyPreferences.length) {
    await pricingService.updatePricePreferences(
      { attribute: "currency_code", value: CURRENCY_CODE },
      { is_tax_inclusive: true },
    )
  } else {
    await pricingService.createPricePreferences({
      attribute: "currency_code",
      value: CURRENCY_CODE,
      is_tax_inclusive: true,
    })
  }

  logger.info(`FORMA seed: ${CURRENCY_CODE.toUpperCase()} prices are tax-inclusive.`)

  // --- Stock location ------------------------------------------------------
  let [stockLocation] = await stockLocationService.listStockLocations({
    name: STOCK_LOCATION_NAME,
  })

  if (!stockLocation) {
    const { result } = await createStockLocationsWorkflow(container).run({
      input: {
        locations: [
          {
            name: STOCK_LOCATION_NAME,
            address: {
              address_1: "",
              city: "Bucharest",
              country_code: "RO",
            },
          },
        ],
      },
    })
    stockLocation = result[0]
    logger.info(`FORMA seed: created stock location ${stockLocation.id}.`)
  }

  // --- Fulfillment ---------------------------------------------------------
  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: stockLocation.id },
    [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" },
  })

  let [fulfillmentSet] = await fulfillmentService.listFulfillmentSets(
    { name: FULFILLMENT_SET_NAME },
    { relations: ["service_zones"] },
  )

  if (!fulfillmentSet) {
    fulfillmentSet = await fulfillmentService.createFulfillmentSets({
      name: FULFILLMENT_SET_NAME,
      type: "shipping",
      service_zones: [
        {
          name: "Romania",
          geo_zones: [{ country_code: "ro", type: "country" }],
        },
      ],
    })
    logger.info(`FORMA seed: created fulfillment set ${fulfillmentSet.id}.`)
  }

  await link.create({
    [Modules.STOCK_LOCATION]: { stock_location_id: stockLocation.id },
    [Modules.FULFILLMENT]: { fulfillment_set_id: fulfillmentSet.id },
  })

  const serviceZone = fulfillmentSet.service_zones?.[0]
  if (!serviceZone) {
    throw new Error(`Fulfillment set ${fulfillmentSet.id} has no service zone.`)
  }

  let [shippingProfile] = await fulfillmentService.listShippingProfiles({
    type: "default",
  })

  if (!shippingProfile) {
    const { result } = await createShippingProfilesWorkflow(container).run({
      input: {
        data: [{ name: SHIPPING_PROFILE_NAME, type: "default" }],
      },
    })
    shippingProfile = result[0]
  }

  const [existingShippingOption] = await fulfillmentService.listShippingOptions({
    name: SHIPPING_OPTION_NAME,
  })

  if (!existingShippingOption) {
    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: SHIPPING_OPTION_NAME,
          price_type: "flat",
          provider_id: "manual_manual",
          service_zone_id: serviceZone.id,
          shipping_profile_id: shippingProfile.id,
          type: {
            label: "Standard",
            description: "Tracked delivery within Romania (provisional rate).",
            code: "standard-ro",
          },
          prices: [{ region_id: region.id, amount: toMedusaAmount(SHIPPING_AMOUNT_MINOR) }],
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    logger.info("FORMA seed: created provisional 25 RON Romania shipping option.")
  }

  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: {
      id: stockLocation.id,
      add: [salesChannel.id],
    },
  })

  // --- Publishable API key -------------------------------------------------
  const { data: apiKeys } = await query.graph({
    entity: "api_key",
    fields: ["id", "title", "type"],
    filters: { type: "publishable" },
  })

  let publishableApiKeyId: string | undefined = apiKeys.find(
    (key) => key.title === PUBLISHABLE_KEY_TITLE,
  )?.id

  if (!publishableApiKeyId) {
    const {
      result: [createdKey],
    } = await createApiKeysWorkflow(container).run({
      input: {
        api_keys: [
          {
            title: PUBLISHABLE_KEY_TITLE,
            type: "publishable",
            created_by: "seed",
          },
        ],
      },
    })
    publishableApiKeyId = createdKey.id
    logger.info(`FORMA seed: created publishable API key ${publishableApiKeyId}.`)
  }

  await linkSalesChannelsToApiKeyWorkflow(container).run({
    input: {
      id: publishableApiKeyId,
      add: [salesChannel.id],
    },
  })

  // --- Categories ----------------------------------------------------------
  const allCategoryHandles = seed.categories.flatMap((category) => [
    category.handle,
    ...category.subcategories.map((subcategory) => subcategory.handle),
  ])

  const existingCategories = await productService.listProductCategories(
    { handle: allCategoryHandles },
    { select: ["id", "handle"] },
  )
  const categoryIds = new Map<string, string>(
    existingCategories.map((category) => [category.handle, category.id]),
  )

  const topLevelToCreate = seed.categories
    .filter((category) => !categoryIds.has(category.handle))
    .map((category) => ({
      name: category.name,
      handle: category.handle,
      description: category.description,
      is_active: true,
      is_internal: false,
      rank: category.rank,
    }))

  if (topLevelToCreate.length) {
    const { result } = await createProductCategoriesWorkflow(container).run({
      input: { product_categories: topLevelToCreate },
    })
    for (const category of result) {
      categoryIds.set(category.handle, category.id)
    }
    logger.info(`FORMA seed: created ${result.length} top-level categories.`)
  }

  const subcategoriesToCreate = seed.categories.flatMap((category) => {
    const parentId = categoryIds.get(category.handle)
    if (!parentId) {
      throw new Error(`Missing parent category for ${category.handle}.`)
    }

    return category.subcategories
      .filter((subcategory) => !categoryIds.has(subcategory.handle))
      .map((subcategory, index) => ({
        name: subcategory.name,
        handle: subcategory.handle,
        description: subcategory.note,
        is_active: true,
        is_internal: false,
        rank: index,
        parent_category_id: parentId,
      }))
  })

  if (subcategoriesToCreate.length) {
    const { result } = await createProductCategoriesWorkflow(container).run({
      input: { product_categories: subcategoriesToCreate },
    })
    for (const category of result) {
      categoryIds.set(category.handle, category.id)
    }
    logger.info(`FORMA seed: created ${result.length} subcategories.`)
  }

  // --- Collections ---------------------------------------------------------
  const existingCollections = await productService.listProductCollections(
    { handle: seed.collections.map((collection) => collection.handle) },
    { select: ["id", "handle"] },
  )
  const collectionIds = new Map<string, string>(
    existingCollections.map((collection) => [collection.handle, collection.id]),
  )

  const collectionsToCreate = seed.collections
    .filter((collection) => !collectionIds.has(collection.handle))
    .map((collection) => ({
      title: collection.title,
      handle: collection.handle,
      metadata: { description: collection.description },
    }))

  if (collectionsToCreate.length) {
    const { result } = await createCollectionsWorkflow(container).run({
      input: { collections: collectionsToCreate },
    })
    for (const collection of result) {
      collectionIds.set(collection.handle, collection.id)
    }
    logger.info(`FORMA seed: created ${result.length} collections.`)
  }

  // --- Products ------------------------------------------------------------
  const existingProducts = await productService.listProducts(
    { handle: seed.products.map((product) => product.handle) },
    { select: ["id", "handle", "metadata", "thumbnail"], relations: ["images"] },
  )
  const existingProductHandles = new Set(
    existingProducts.map((product) => product.handle),
  )

  // Copy fixes to `metadata.forma` (such as bilingual lead-time labels) must
  // reach products that already exist, so sync the seeded metadata in place.
  // The same pass repoints thumbnail and image URLs when the public asset base
  // changes (local `/renders` in development, the bucket in staging), so a
  // re-seed after switching `PUBLIC_ASSET_BASE_URL` fixes existing products
  // instead of only new ones.
  for (const existing of existingProducts) {
    const seeded = seed.products.find(
      (product) => product.handle === existing.handle,
    )
    if (!seeded) continue

    const current = (existing.metadata ?? {}) as Record<string, unknown>
    const next = { ...current, forma: seeded.metadata.forma }
    const metadataChanged = canonicalJson(current) !== canonicalJson(next)

    const expectedThumbnail = assetUrl(seeded.thumbnail_path)
    const thumbnailChanged = existing.thumbnail !== expectedThumbnail

    const existingImages = [...(existing.images ?? [])].sort(
      (a, b) => (a.rank ?? 0) - (b.rank ?? 0),
    )
    const expectedImages = seeded.images.map((image, index) => ({
      url: assetUrl(image.path),
      metadata: { alt: image.alt, rank: index },
    }))
    const imagesChanged =
      existingImages.length !== expectedImages.length ||
      expectedImages.some((image, index) => existingImages[index]?.url !== image.url)

    if (!metadataChanged && !thumbnailChanged && !imagesChanged) continue

    await productService.updateProducts(existing.id, {
      ...(metadataChanged ? { metadata: next } : {}),
      ...(thumbnailChanged ? { thumbnail: expectedThumbnail } : {}),
      ...(imagesChanged
        ? {
            images: expectedImages.map((image, index) =>
              existingImages[index]
                ? { id: existingImages[index].id, ...image }
                : image,
            ),
          }
        : {}),
    })
    logger.info(`FORMA seed: refreshed ${existing.handle}.`)
  }

  const productsToCreate = seed.products
    .filter((product) => !existingProductHandles.has(product.handle))
    .map((product) => {
      const categoryId = categoryIds.get(product.category_handle)
      if (!categoryId) {
        throw new Error(`Missing category ${product.category_handle} for ${product.handle}.`)
      }

      const collectionId = product.collection_handles[0]
        ? collectionIds.get(product.collection_handles[0])
        : undefined

      const managesInventory = product.metadata.forma.availability === "ready"

      return {
        title: product.title,
        subtitle: product.subtitle ?? null,
        description: product.description,
        handle: product.handle,
        status: ProductStatus.PUBLISHED,
        thumbnail: assetUrl(product.thumbnail_path),
        images: product.images.map((image, index) => ({
          url: assetUrl(image.path),
          metadata: { alt: image.alt, rank: index },
        })),
        options: product.options,
        variants: product.variants.map((variant) => ({
          title: variant.title,
          sku: variant.sku,
          options: variant.options,
          manage_inventory: managesInventory,
          allow_backorder: false,
          weight: variant.weight_grams,
          ...(variant.price_ron_minor === null
            ? {}
            : {
                prices: [
                  {
                    amount: toMedusaAmount(variant.price_ron_minor),
                    currency_code: CURRENCY_CODE,
                  },
                ],
              }),
        })),
        category_ids: [categoryId],
        ...(collectionId ? { collection_id: collectionId } : {}),
        sales_channels: [{ id: salesChannel.id }],
        shipping_profile_id: shippingProfile.id,
        metadata: product.metadata,
      }
    })

  if (productsToCreate.length) {
    await createProductsWorkflow(container).run({
      input: { products: productsToCreate },
    })
    logger.info(`FORMA seed: created ${productsToCreate.length} products.`)
  } else {
    logger.info("FORMA seed: all products already exist.")
  }

  // --- Hidden commission-charge product (§9.6, §8.7.3 G11) -------------------
  //
  // The deposit/balance checkout workflows add the server-computed charge to
  // a cart as ONE line item on this hidden variant at a custom `unit_price`
  // (Medusa's sanctioned custom-item pricing). What keeps it safe:
  //
  // - The product MUST be `published`: Medusa 2.23.1 refuses `addToCart` for a
  //   variant whose product is not published.
  // - It MUST NOT sit in the FORMA Storefront channel: the storefront lists
  //   every published product in the publishable key's channels, so a listed
  //   service product would change the /shop counts the e2e matrix asserts.
  //   It lives in a dedicated internal channel that no publishable key
  //   scopes, so it is purchasable from server workflows but never listed.
  // - The variant carries the commission floor as its real price (G11): a
  //   customer who adds it through the native Store API, bypassing the
  //   commission checkout, pays the floor instead of 0.
  // - `manage_inventory: false` + `allow_backorder: true` so stock
  //   confirmation never refuses the charge item; the checkout's line item
  //   additionally passes `requires_shipping: false` per item, so a
  //   non-merchandised charge cart never demands a shipping option.
  let [internalSalesChannel] = await salesChannelService.listSalesChannels({
    name: COMMISSION_CHARGE_SALES_CHANNEL_NAME,
  })

  if (!internalSalesChannel) {
    const { result } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          {
            name: COMMISSION_CHARGE_SALES_CHANNEL_NAME,
            description: "Internal commission charges (never listed publicly)",
          },
        ],
      },
    })
    internalSalesChannel = result[0]
    logger.info(`FORMA seed: created internal sales channel ${internalSalesChannel.id}.`)
  }

  const [existingChargeProduct] = await productService.listProducts(
    { handle: COMMISSION_CHARGE_PRODUCT_HANDLE },
    { select: ["id", "handle"] },
  )

  if (!existingChargeProduct) {
    await createProductsWorkflow(container).run({
      input: {
        products: [
          {
            title: "Commission charge",
            subtitle: null,
            description:
              "Internal line item for a portrait commission deposit or balance. " +
              "The charged amount is set by the server per commission; the listed " +
              "price is the safe floor (§8.7.3 G11).",
            handle: COMMISSION_CHARGE_PRODUCT_HANDLE,
            status: ProductStatus.PUBLISHED,
            options: [{ title: "Charge", values: ["Commission"] }],
            variants: [
              {
                title: "Commission charge",
                sku: COMMISSION_CHARGE_VARIANT_SKU,
                options: { Charge: "Commission" },
                manage_inventory: false,
                allow_backorder: true,
                prices: [
                  {
                    amount: toMedusaAmount(COMMISSION_CHARGE_MINIMUM_MINOR),
                    currency_code: CURRENCY_CODE,
                  },
                ],
              },
            ],
            sales_channels: [{ id: internalSalesChannel.id }],
            metadata: {
              data_status: "internal",
              forma: { internal: true, availability: "custom" },
            },
          },
        ],
      },
    })
    logger.info("FORMA seed: created the hidden commission-charge product.")
  } else {
    logger.info("FORMA seed: the hidden commission-charge product already exists.")
  }

  // --- Hidden custom-print product (§9.7 item 2575) ---------------------------
  //
  // An accepted quote converts into one line item on this variant at the
  // server-set `unit_price` from the accepted snapshot. Same three rules as the
  // commission charge above, for the same reasons: published (Medusa refuses
  // `addToCart` otherwise), in an internal channel no publishable key scopes
  // (so `/shop` counts stay honest), and a real floor price so a direct Store
  // API add cannot buy a custom print for nothing.
  let [quoteSalesChannel] = await salesChannelService.listSalesChannels({
    name: QUOTE_SALES_CHANNEL_NAME,
  })

  if (!quoteSalesChannel) {
    const { result } = await createSalesChannelsWorkflow(container).run({
      input: {
        salesChannelsData: [
          {
            name: QUOTE_SALES_CHANNEL_NAME,
            description: "Internal custom-print quotes (never listed publicly)",
          },
        ],
      },
    })
    quoteSalesChannel = result[0]
    logger.info(`FORMA seed: created internal sales channel ${quoteSalesChannel.id}.`)
  }

  const [existingCustomPrintProduct] = await productService.listProducts(
    { handle: CUSTOM_PRINT_PRODUCT_HANDLE },
    { select: ["id", "handle"] },
  )

  if (!existingCustomPrintProduct) {
    await createProductsWorkflow(container).run({
      input: {
        products: [
          {
            title: "Custom print",
            subtitle: null,
            description:
              "Internal line item for an accepted instant quote. The charged " +
              "amount is set by the server from the accepted price snapshot; " +
              "the listed price is a safe floor.",
            handle: CUSTOM_PRINT_PRODUCT_HANDLE,
            status: ProductStatus.PUBLISHED,
            options: [{ title: "Print", values: ["Custom"] }],
            variants: [
              {
                title: "Custom print",
                sku: CUSTOM_PRINT_VARIANT_SKU,
                options: { Print: "Custom" },
                manage_inventory: false,
                allow_backorder: true,
                prices: [
                  {
                    amount: toMedusaAmount(CUSTOM_PRINT_MINIMUM_MINOR),
                    currency_code: CURRENCY_CODE,
                  },
                ],
              },
            ],
            sales_channels: [{ id: quoteSalesChannel.id }],
            // A print is a physical good: without this profile the cart item
            // cannot be covered by any shipping method and completion refuses
            // with "shipping profiles ... not satisfied" (§9.7 item 2576).
            shipping_profile_id: shippingProfile.id,
            metadata: {
              data_status: "internal",
              forma: { internal: true, availability: "custom" },
            },
          },
        ],
      },
    })
    logger.info("FORMA seed: created the hidden custom-print product.")
  } else {
    logger.info("FORMA seed: the hidden custom-print product already exists.")
  }

  // The quote channel must reach the stock location's fulfillment set, or the
  // cart it owns can list no shipping option at all and completion is
  // impossible (§9.7 item 2576). Linking a channel is idempotent here, exactly
  // as the storefront channel's link above is on every re-seed.
  await linkSalesChannelsToStockLocationWorkflow(container).run({
    input: {
      id: stockLocation.id,
      add: [quoteSalesChannel.id],
    },
  })

  // Repair for a product that predates the attachment: an item without a
  // shipping profile can never be covered by a shipping method.
  const [printProduct] = await productService.listProducts(
    { handle: CUSTOM_PRINT_PRODUCT_HANDLE },
    { select: ["id", "handle"] },
  )
  if (printProduct) {
    const { data: printProfileRows } = await query.graph({
      entity: "product",
      fields: ["id", "shipping_profile.id"],
      filters: { id: printProduct.id },
    })
    if (!printProfileRows[0]?.shipping_profile?.id) {
      await updateProductsWorkflow(container).run({
        input: {
          selector: { id: printProduct.id },
          update: { shipping_profile_id: shippingProfile.id },
        },
      })
      logger.info(
        "FORMA seed: attached the shipping profile to the hidden custom-print product.",
      )
    }
  }

  // --- Price sync (PLAN.md §11 D-73) ---------------------------------------
  //
  // The unit boundary changed: a FORMA amount is bani, a Medusa price is a
  // major-unit decimal. Products created before the fix still carry the bani
  // number as lei — a 550.00 RON ring stored as 55,000.00 — and the create
  // paths above never touch an existing row, so the corrected amount is
  // written here. `verify:catalog` asserts the absolute amount per variant,
  // which is what makes this pass part of the fix rather than a convenience.
  //
  // `updatePriceSets` treats the incoming list as the complete set for that
  // price set (anything omitted is deleted), so every existing amount is sent
  // back with its id and only the RON one is changed.
  const expectedPriceMinor = new Map<string, number>()
  for (const product of seed.products) {
    for (const variant of product.variants) {
      if (variant.price_ron_minor !== null) {
        expectedPriceMinor.set(variant.sku, variant.price_ron_minor)
      }
    }
  }
  expectedPriceMinor.set(COMMISSION_CHARGE_VARIANT_SKU, COMMISSION_CHARGE_MINIMUM_MINOR)
  expectedPriceMinor.set(CUSTOM_PRINT_VARIANT_SKU, CUSTOM_PRINT_MINIMUM_MINOR)

  type PriceRow = {
    id: string
    amount: number | string
    currency_code: string
    region_id?: string | null
  }
  const priceSetTargets: { label: string; priceSetId: string; expectedMinor: number; prices: PriceRow[] }[] = []

  const { data: variantPriceRows } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "sku",
      "price_set.id",
      "price_set.prices.id",
      "price_set.prices.amount",
      "price_set.prices.currency_code",
      "price_set.prices.region_id",
    ],
    filters: { sku: [...expectedPriceMinor.keys()] },
  })
  for (const row of variantPriceRows as {
    sku?: string | null
    price_set?: { id?: string; prices?: PriceRow[] } | null
  }[]) {
    const expectedMinor = row.sku ? expectedPriceMinor.get(row.sku) : undefined
    if (!row.sku || expectedMinor === undefined || !row.price_set?.id) continue
    priceSetTargets.push({
      label: row.sku,
      priceSetId: row.price_set.id,
      expectedMinor,
      prices: row.price_set.prices ?? [],
    })
  }

  // The shipping option prices are not reachable through `price_set` in the
  // query graph (the fulfilment module exposes them as `prices`), so they are
  // updated through the fulfilment workflow instead.
  const { data: shippingPriceRows } = await query.graph({
    entity: "shipping_option",
    fields: ["id", "name", "prices.id", "prices.amount", "prices.currency_code"],
    filters: { name: SHIPPING_OPTION_NAME },
  })
  const expectedShippingAmount = toMedusaAmount(SHIPPING_AMOUNT_MINOR)
  for (const row of shippingPriceRows as {
    id: string
    name?: string
    prices?: { id: string; amount: number | string; currency_code?: string }[] | null
  }[]) {
    const ron =
      (row.prices ?? []).find((price) => price.currency_code === CURRENCY_CODE) ??
      (row.prices ?? [])[0]
    if (!ron || Number(ron.amount) === expectedShippingAmount) continue

    await updateShippingOptionsWorkflow(container).run({
      input: [
        {
          id: row.id,
          prices: [{ id: ron.id, amount: expectedShippingAmount }],
        },
      ],
    })
    logger.info(
      `FORMA seed: repriced ${row.name ?? "shipping option"} to ${expectedShippingAmount} ${CURRENCY_CODE.toUpperCase()} (was ${Number(ron.amount)}).`,
    )
  }

  let pricesUpdated = 0
  for (const target of priceSetTargets) {
    const expectedAmount = toMedusaAmount(target.expectedMinor)
    const ron = target.prices.find((price) => price.currency_code === CURRENCY_CODE)
    if (ron && Number(ron.amount) === expectedAmount) continue

    const prices = target.prices.map((price) => ({
      id: price.id,
      amount: price.id === ron?.id ? expectedAmount : Number(price.amount),
      currency_code: price.currency_code,
      ...(price.region_id ? { region_id: price.region_id } : {}),
    }))
    if (!ron) {
      prices.push({
        id: "",
        amount: expectedAmount,
        currency_code: CURRENCY_CODE,
      } as (typeof prices)[number])
    }
    await pricingService.updatePriceSets(target.priceSetId, {
      // The empty id marks a new price; the whole list must be present.
      prices: prices.map((price) => (price.id ? price : { ...price, id: undefined })),
    })
    pricesUpdated += 1
    logger.info(
      `FORMA seed: repriced ${target.label} to ${expectedAmount} ${CURRENCY_CODE.toUpperCase()} (was ${ron ? Number(ron.amount) : "unset"}).`,
    )
  }
  if (pricesUpdated === 0) {
    logger.info("FORMA seed: prices already carry the major-unit amount.")
  }

  // --- Inventory levels ----------------------------------------------------
  const stockBySku = new Map<string, number>()
  for (const product of seed.products) {
    if (product.metadata.forma.availability !== "ready") continue

    for (const variant of product.variants) {
      if (variant.stock !== null) {
        stockBySku.set(variant.sku, variant.stock)
      }
    }
  }

  const { data: inventoryItems } = await query.graph({
    entity: "inventory_item",
    fields: ["id", "sku"],
  })

  const existingLevels = await inventoryService.listInventoryLevels({
    location_id: stockLocation.id,
  })
  const stockedItemIds = new Set(
    existingLevels.map((level) => level.inventory_item_id),
  )

  const levelsToCreate = inventoryItems.flatMap((item) => {
    if (!item.sku || !stockBySku.has(item.sku) || stockedItemIds.has(item.id)) {
      return []
    }

    return [
      {
        inventory_item_id: item.id,
        location_id: stockLocation.id,
        stocked_quantity: stockBySku.get(item.sku)!,
      },
    ]
  })

  if (levelsToCreate.length) {
    await createInventoryLevelsWorkflow(container).run({
      input: { inventory_levels: levelsToCreate },
    })
    logger.info(`FORMA seed: created ${levelsToCreate.length} inventory levels.`)
  }

  // --- Store defaults ------------------------------------------------------
  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        name: STORE_NAME,
        supported_currencies: [
          {
            currency_code: CURRENCY_CODE,
            is_default: true,
            is_tax_inclusive: true,
          },
        ],
        supported_locales: [{ locale_code: "ro" }, { locale_code: "en" }],
        default_sales_channel_id: salesChannel.id,
        default_region_id: region.id,
        default_location_id: stockLocation.id,
      },
    },
  })

  logger.info("FORMA seed: complete.")
}
