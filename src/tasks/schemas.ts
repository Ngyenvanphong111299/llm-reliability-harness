import { z } from "zod";

export const productExtractionSchema = z.object({
  sku: z.string(),
  name: z.string(),
  price_usd: z.number(),
  category: z.string(),
  in_stock: z.boolean(),
});

export type ProductExtraction = z.infer<typeof productExtractionSchema>;

export const confidenceBucketSchema = z.enum(["low", "medium", "high"]);

export const leadResearchSchema = z.object({
  company_name: z.string(),
  domain: z.string(),
  industry: z.string(),
  employee_range: z.string(),
  confidence: confidenceBucketSchema,
  sources: z.array(z.string().url()).min(1),
});

export type LeadResearch = z.infer<typeof leadResearchSchema>;