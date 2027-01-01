import {typedCableBrandSchema} from "./cable-brand.js";
import { z } from "zod";
const quantity = z
  .string()
  .regex(
    /^\d{1,8}(\.\d{1,4})?$/,
    "Enter a non-negative quantity with up to four decimals.",
  );
const additionalItemSchema = z
  .object({
    description: z.string().trim().min(1).max(1500),
    specification: z.string().trim().max(1500).default(""),
    qty: quantity.refine((v) => Number(v) > 0),
    unit: z.string().trim().min(1).max(20),
    unitCost: quantity,
    taxRate: z.enum(["0", "10", "18"]),
    // Item ID from the Items database, or a new one kept in this document only (owner request,
    // 15 December 2026). The database is never changed from here.
    itemId: z.string().trim().max(100).optional(),
    // 'selling': unitCost is the customer selling price per unit before sales tax, quoted without
    // markup. Absent on older BOQs, where unitCost stays a buying cost with markup added.
    priceBasis: z.literal("selling").optional(),
    // Shown with the additional item above as one price (owner request, 17 December 2026). Ignored on the first item.
    withPrevious: z.boolean().optional(),
  })
  .strict();
export const surveySchema = z
  .object({
    family: z.enum(["solar-hybrid", "bess-only", "direct-product"]).optional(),
    // Direct Product Sale rows. The quotation document is editable for this document only (owner request,
    // 15 December 2026): customer wording, a selling price per unit before tax, extra rows ('custom', key = an
    // existing or new Item ID) and rows shown with the row above as one price. The Items database never changes.
    directProducts: z.array(z.object({kind:z.enum(["item","bess","custom"]),key:z.string().trim().min(1).max(200),qty:quantity.refine(v=>Number(v)>0),brandId:z.number().int().positive().optional(),brandName:typedCableBrandSchema.optional(),description:z.string().trim().min(1).max(1500).optional(),unitPrice:z.string().regex(/^\d{1,12}(\.\d{1,4})?$/,"Enter a price with up to four decimals.").optional(),unit:z.string().trim().min(1).max(20).optional(),withPrevious:z.boolean().optional()}).strict()).min(1).max(60).optional(),
    saleType: z.enum(["Tax Deal", "Cash Deal"]).optional(),
    cashGstTreatment: z.enum(["Included in selling price", "No GST added"]).optional(),
    sourceMode: z.enum(["Survey", "General quotation"]).optional(),
    customerId: z.number().int().min(0),
    siteName: z.string().trim().min(1).max(200),
    siteCode: z
      .string()
      .trim()
      .min(1)
      .max(30)
      .regex(/^[A-Za-z0-9_-]+$/),
    location: z.string().trim().max(1000),
    panelQty: z.number().int().min(0).max(1000000),
    panelWattage: quantity,
    structure: z.enum(["L1", "L2", "L3", "Elevated"]),
    dcMetres: quantity,
    acInverter16: quantity.optional(),
    spInverterTerminationMetres: quantity.optional(),
    acInverter25: quantity.optional(),
    acTerminationMode: z.enum(["Fixed", "Measured"]).optional(),
    acPanel16: quantity.optional(),
    acPanel25: quantity.optional(),
    spLoadPanelRunMetres: quantity.optional(),

    spIncludeEarthingBore: z.boolean().optional(),
    earth25: quantity,
    earth6: quantity,
    earth10: quantity,
    bessId: z
      .string()
      .regex(/^(BESS-\d+-\d+|6-(5|10|15|20|25|30|35|40|45|50|55|60))$/)
      .optional(),
    inverter: z.string().min(1).max(30),
    batteryKwh: z.number().int().min(0).max(120),
    smartMeter: z.boolean(),
    genset: z.boolean(),
    brands: z
      .object({
        solar: z.number().int().min(0).default(0),
        inverter: z.number().int().min(0).default(0),
        battery: z.number().int().min(0).default(0),
        cable: z.number().int().min(0).default(0),
        switchgear: z.number().int().min(0).default(0),
      })
      .strict(),
    preparedBy: z.string().trim().min(1).max(100),
    brandSelections:z.object({solar:z.array(z.number().int().positive()).max(30).optional(),inverter:z.array(z.number().int().positive()).max(30).optional(),battery:z.array(z.number().int().positive()).max(30).optional(),cable:z.array(z.number().int().positive()).max(30).optional(),switchgear:z.array(z.number().int().positive()).max(30).optional()}).strict().optional(),
    /** A cable brand typed by the Coordinator, alone or beside the listed ones (server/boq/cable-brand.ts). */
    cableBrandOther: typedCableBrandSchema.optional(),
    specifications: z
      .record(z.string().min(1).max(200), z.string().trim().min(1).max(1500))
      .optional(),
    // One additional item (BOQs saved up to 17 December 2026) or several (owner request, 17 December 2026).
    // A BOQ uses one of the two; server/boq/additional-item.ts reads both.
    additionalItem: additionalItemSchema.optional(),
    additionalItems: z.array(additionalItemSchema).min(1).max(20).optional(),
    uploadIds: z.array(z.uuid()).max(10).default([]),
    ocrText: z.string().max(100000).default(""),
    ocrReviewed: z.boolean().default(false),
  })
  .strict();
export const surveyDraftSchema = surveySchema
  .partial()
  .extend({
    siteName: z.string().trim().max(200).default(""),
    siteCode: z
      .string()
      .trim()
      .max(30)
      .regex(/^[A-Za-z0-9_-]*$/)
      .default(""),
    panelQty: z.number().int().min(0).max(1000000).optional(),
    panelWattage: z.union([quantity, z.literal("")]).optional(),
    preparedBy: z.string().trim().max(100).default(""),
    brands: surveySchema.shape.brands.partial().default({}),
    uploadIds: surveySchema.shape.uploadIds,
    ocrText: surveySchema.shape.ocrText,
    ocrReviewed: surveySchema.shape.ocrReviewed,
  })
  .strict();
export type SurveyDraft = z.infer<typeof surveyDraftSchema>;
export type Survey = z.infer<typeof surveySchema>;
export function recommendSiteCode(name: string) {
  return (
    name.match(/\b\d{4,6}\b/)?.[0] ??
    name
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 6)
      .toUpperCase()
  );
}

