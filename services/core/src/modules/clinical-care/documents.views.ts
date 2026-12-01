import type { Prisma } from '../../generated/prisma/client.js';

export const templateSelect = {
  id: true,
  kind: true,
  title: true,
  body: true,
  updatedAt: true,
} satisfies Prisma.DocumentTemplateSelect;

/** `DocumentTemplate` in the contract. */
export function toTemplateView(t: Prisma.DocumentTemplateGetPayload<{ select: typeof templateSelect }>) {
  return { id: t.id, kind: t.kind, title: t.title, body: t.body, updatedAt: t.updatedAt.toISOString() };
}

export const issuedDocumentSelect = {
  id: true,
  appointmentId: true,
  kind: true,
  title: true,
  body: true,
  templateId: true,
  issuedAt: true,
  issuedBy: { select: { id: true, name: true } },
} satisfies Prisma.IssuedDocumentSelect;

/** `IssuedDocument` in the contract. */
export function toIssuedDocumentView(d: Prisma.IssuedDocumentGetPayload<{ select: typeof issuedDocumentSelect }>) {
  return {
    id: d.id,
    appointmentId: d.appointmentId,
    kind: d.kind,
    title: d.title,
    body: d.body,
    templateId: d.templateId,
    issuedBy: d.issuedBy,
    issuedAt: d.issuedAt.toISOString(),
  };
}
