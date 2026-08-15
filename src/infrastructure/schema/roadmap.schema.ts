/**
 * zod schema for `roadmap.yaml`.
 *
 * The roadmap is presentation data — what to show for a transaction set the
 * engine cannot handle yet — so it lives out here with the other
 * framework-specific validation rather than anywhere near the domain.
 */

import { z } from 'zod';

export const roadmapContactSchema = z
  .object({
    repositoryUrl: z.string().url().optional(),
    issuesUrl: z.string().url().optional(),
    buttonLabel: z.string().min(1).optional(),
    headline: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
  })
  .strict();

export const plannedTransactionSetSchema = z
  .object({
    transactionSet: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1).optional(),
    summary: z.string().optional(),
    audience: z.string().optional(),
    notes: z.array(z.string()).optional(),
  })
  .strict();

export const roadmapSchema = z
  .object({
    contact: roadmapContactSchema.optional(),
    planned: z.array(plannedTransactionSetSchema).optional(),
  })
  .strict();

export type RawRoadmap = z.infer<typeof roadmapSchema>;
