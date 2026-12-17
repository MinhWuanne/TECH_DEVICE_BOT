import { prisma } from "../config/database";

export async function writeAudit(input: {
  adminId?: bigint | null;
  action: string;
  entityType: string;
  entityId?: bigint | null;
  description?: string;
  oldData?: unknown;
  newData?: unknown;
}) {
  await prisma.audit_logs.create({
    data: {
      admin_id: input.adminId ?? null,
      action: input.action,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      description: input.description ?? null,
      old_data: input.oldData === undefined ? null : JSON.stringify(input.oldData),
      new_data: input.newData === undefined ? null : JSON.stringify(input.newData)
    }
  });
}
