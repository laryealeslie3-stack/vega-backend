import { z } from 'zod';
import { one, rows, pool, camelize } from '../../db/pg';
import { bearer, errors, IdParams } from '../../schemas/common';
import { FlowConfigDto, FlowStepAdminDto, FlowStepType } from '../../schemas/booking';
import type { AppPlugin } from '../../types/app';
import { notFound } from '../../utils/errors';
import { CategoryParams } from '../bookings/schemas';
import { loadRules, type Slug } from '../bookings/pricing';

// Schemas for admin operations
const CreateStepBody = z.object({
  stepKey: z.string().trim().min(1).max(50).describe('Unique key for routing: cleaning-type, home-size, extras'),
  title: z.string().trim().min(1).max(100),
  subtitle: z.string().trim().max(200).optional(),
  stepType: FlowStepType,
  fields: z.array(z.string().trim().min(1).max(50)).min(1).max(10).describe('Pricing field names'),
  isRequired: z.boolean().optional(),
  icon: z.string().trim().max(50).optional(),
});

const UpdateStepBody = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  subtitle: z.string().trim().max(200).optional(),
  stepType: FlowStepType.optional(),
  fields: z.array(z.string().trim().min(1).max(50)).max(10).optional(),
  isRequired: z.boolean().optional(),
  isActive: z.boolean().optional(),
  icon: z.string().trim().max(50).optional(),
});

const ReorderBody = z.object({
  stepIds: z.array(z.string().uuid()).min(1).max(20).describe('Step IDs in the new order'),
});

interface FlowStepRow {
  id: string;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
  stepOrder: number;
  stepKey: string;
  title: string;
  subtitle: string | null;
  stepType: string;
  fields: string[];
  isRequired: boolean;
  isActive: boolean;
  icon: string | null;
  createdAt: string;
  updatedAt: string;
}

interface FlowConfigRow {
  categorySlug: string;
  configSteps: number;
  totalSteps: number;
  steps: unknown[];
}

/** Admin endpoints for managing booking flow steps */
export const adminFlowStepsRoutes: AppPlugin = async (app) => {
  const base = { tags: ['Admin: Flow Steps'], security: bearer };

  // Get flow configuration for a category
  app.get('/admin/flow-steps/:category', {
    schema: {
      ...base,
      summary: 'Get booking flow configuration for a category',
      description: 'Returns all steps (including inactive) for admin management.',
      params: CategoryParams,
      response: { 200: FlowConfigDto.extend({ steps: z.array(FlowStepAdminDto) }), ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const slug = req.params.category as Slug;
    
    // Get all steps including inactive - use pool.query for raw SQL
    const result = await pool.query(
      'SELECT * FROM v_booking_flow_steps WHERE category_slug = $1 ORDER BY step_order',
      [slug]
    );
    const stepsList = result.rows.map((r) => camelize<FlowStepRow>(r));
    
    // Get category info from pricing rules
    const rules = await loadRules(slug);
    const base = rules.find(r => r.ruleKey === 'base');
    if (!base) throw notFound('Category not found');
    
    const activeSteps = stepsList.filter(s => s.isActive);
    
    return {
      category: slug,
      categoryId: base.categoryId,
      categoryName: base.categoryName,
      configSteps: activeSteps.length,
      totalSteps: activeSteps.length + 3, // +3 for choose-cleaner, schedule, confirmation
      steps: stepsList.map(s => ({
        id: s.id,
        categoryId: s.categoryId,
        categorySlug: s.categorySlug,
        stepOrder: s.stepOrder,
        stepKey: s.stepKey,
        title: s.title,
        subtitle: s.subtitle,
        stepType: s.stepType,
        fields: s.fields,
        isRequired: s.isRequired,
        isActive: s.isActive,
        icon: s.icon,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
    };
  });

  // Create a new step
  app.post('/admin/flow-steps/:category', {
    schema: {
      ...base,
      summary: 'Add a new booking flow step',
      description: 'Creates a new step at the end of the flow. Use reorder to change position.',
      params: CategoryParams,
      body: CreateStepBody,
      response: { 201: FlowStepAdminDto, ...errors(400, 401, 403, 404, 409) },
    },
  }, async (req, reply) => {
    const b = req.body;
    const result = await rows<FlowStepRow>('fn_admin_flow_step_create', [
      req.auth!.id,
      req.params.category,
      b.stepKey,
      b.title,
      b.subtitle ?? null,
      b.stepType,
      b.fields,
      b.isRequired ?? true,
      b.icon ?? null,
    ]);
    
    if (!result[0]) throw notFound('Failed to create step');
    const s = result[0];
    
    return reply.code(201).send({
      id: s.id,
      categoryId: s.categoryId,
      categorySlug: s.categorySlug,
      stepOrder: s.stepOrder,
      stepKey: s.stepKey,
      title: s.title,
      subtitle: s.subtitle,
      stepType: s.stepType,
      fields: s.fields,
      isRequired: s.isRequired,
      isActive: s.isActive,
      icon: s.icon,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    });
  });

  // Update a step
  app.patch('/admin/flow-steps/:id', {
    schema: {
      ...base,
      summary: 'Update a booking flow step',
      description: 'Updates step properties. Fields not provided are left unchanged.',
      params: IdParams,
      body: UpdateStepBody,
      response: { 200: FlowStepAdminDto, ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const b = req.body;
    const result = await rows<FlowStepRow>('fn_admin_flow_step_update', [
      req.auth!.id,
      req.params.id,
      b.title ?? null,
      b.subtitle ?? null,
      b.stepType ?? null,
      b.fields ?? null,
      b.isRequired ?? null,
      b.isActive ?? null,
      b.icon ?? null,
    ]);
    
    if (!result[0]) throw notFound('Step not found');
    const s = result[0];
    
    return {
      id: s.id,
      categoryId: s.categoryId,
      categorySlug: s.categorySlug,
      stepOrder: s.stepOrder,
      stepKey: s.stepKey,
      title: s.title,
      subtitle: s.subtitle,
      stepType: s.stepType,
      fields: s.fields,
      isRequired: s.isRequired,
      isActive: s.isActive,
      icon: s.icon,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  });

  // Reorder steps
  app.put('/admin/flow-steps/:category/reorder', {
    schema: {
      ...base,
      summary: 'Reorder booking flow steps',
      description: 'Sets the order of steps. All step IDs for the category must be provided.',
      params: CategoryParams,
      body: ReorderBody,
      response: { 200: z.array(FlowStepAdminDto), ...errors(400, 401, 403, 404) },
    },
  }, async (req) => {
    const result = await rows<FlowStepRow>('fn_admin_flow_step_reorder', [
      req.auth!.id,
      req.params.category,
      req.body.stepIds,
    ]);
    
    return result.map(s => ({
      id: s.id,
      categoryId: s.categoryId,
      categorySlug: s.categorySlug,
      stepOrder: s.stepOrder,
      stepKey: s.stepKey,
      title: s.title,
      subtitle: s.subtitle,
      stepType: s.stepType,
      fields: s.fields,
      isRequired: s.isRequired,
      isActive: s.isActive,
      icon: s.icon,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));
  });

  // Delete a step
  app.delete('/admin/flow-steps/:id', {
    schema: {
      ...base,
      summary: 'Delete a booking flow step',
      description: 'Permanently removes a step. Consider deactivating instead.',
      params: IdParams,
      response: { 204: z.null(), ...errors(400, 401, 403, 404) },
    },
  }, async (req, reply) => {
    await one('fn_admin_flow_step_delete', [req.auth!.id, req.params.id]);
    return reply.code(204).send();
  });
};
