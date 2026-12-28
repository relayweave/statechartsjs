import { z } from "zod"

export const idSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/)
export const dateSchema = z.iso.date()
export const colorSchema = z.enum([
  "coral",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
  "slate",
])
export const prioritySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
])
export const projectSchema = z.strictObject({
  id: idSchema,
  name: z.string().trim().min(1).max(80),
  color: colorSchema,
})
export const taskFieldsSchema = z.strictObject({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000),
  projectId: idSchema,
  dueDate: dateSchema.nullable(),
  priority: prioritySchema,
  labels: z
    .array(z.string().trim().min(1).max(30))
    .max(8)
    .transform((values) => [...new Set(values)]),
})
export const taskSchema = taskFieldsSchema.extend({
  id: idSchema,
  completedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  version: z.number().int().positive(),
})
export const workspaceSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  projects: z.array(projectSchema),
  tasks: z.array(taskSchema),
})
export const commandSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("task.create"),
    task: taskFieldsSchema.extend({ id: idSchema }),
  }),
  z.strictObject({
    type: z.literal("task.update"),
    taskId: idSchema,
    expectedVersion: z.number().int().positive(),
    changes: taskFieldsSchema,
  }),
  z.strictObject({
    type: z.literal("task.complete"),
    taskId: idSchema,
    expectedVersion: z.number().int().positive(),
    completed: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("task.delete"),
    taskId: idSchema,
    expectedVersion: z.number().int().positive(),
  }),
  z.strictObject({ type: z.literal("project.create"), project: projectSchema }),
  z.strictObject({ type: z.literal("project.update"), project: projectSchema }),
  z.strictObject({ type: z.literal("project.delete"), projectId: idSchema }),
])
export const operationSchema = z.strictObject({
  operationId: z.uuid(),
  command: commandSchema,
})
export const receiptSchema = z.strictObject({
  operationId: z.uuid(),
  command: commandSchema,
  committedRevision: z.number().int().positive(),
  workspace: workspaceSchema,
})
export const viewSchema = z.union([
  z.enum(["today", "inbox", "upcoming", "completed", "all"]),
  z.templateLiteral(["project:", idSchema]),
])
export const filterSchema = z.strictObject({
  priority: z.union([z.literal(0), prioritySchema]),
  label: z.string().nullable(),
  sort: z.enum(["default", "priority", "date", "title"]),
})
export type Task = z.infer<typeof taskSchema>
export type TaskFields = z.infer<typeof taskFieldsSchema>
export type Project = z.infer<typeof projectSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type Command = z.infer<typeof commandSchema>
export type Operation = z.infer<typeof operationSchema>
export type Receipt = z.infer<typeof receiptSchema>
export type View = z.infer<typeof viewSchema>
export type Filter = z.infer<typeof filterSchema>

export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

export function shiftDay(day: string, amount: number): string {
  const value = new Date(`${day}T12:00:00`)

  value.setDate(value.getDate() + amount)

  return dayKey(value)
}
