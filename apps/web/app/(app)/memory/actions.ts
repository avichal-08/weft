'use server';

import { refresh } from 'next/cache';
import { deleteMemory, saveMemory, setAutomaticMemory } from '@/lib/api';
import { requireSession } from '@/lib/session';

export async function saveMemoryAction(form: FormData) {
  await requireSession();
  const result = await saveMemory({ kind: form.get('kind'), text: form.get('text') });
  if (!result.ok) return result.body.issues?.[0]?.message ?? 'Could not save the note.';
  refresh();
  return null;
}

export async function deleteMemoryAction(id: string) {
  await requireSession();
  const result = await deleteMemory(id);
  if (!result.ok && result.status !== 404) return 'Could not delete the note.';
  refresh();
  return null;
}

export async function setAutomaticMemoryAction(_previous: string | null, form: FormData) {
  await requireSession();
  const enabled = form.get('enabled');
  if (enabled !== 'true' && enabled !== 'false') return 'Invalid automatic memory setting.';
  const result = await setAutomaticMemory(enabled === 'true');
  if (!result.ok) return 'Could not update automatic memory.';
  refresh();
  return null;
}
