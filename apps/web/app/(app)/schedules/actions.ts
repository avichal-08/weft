'use server';

import { refresh } from 'next/cache';
import { createSchedule, pauseSchedule } from '@/lib/api';
import { requireSession } from '@/lib/session';

export async function createScheduleAction(_previous: string | null, form: FormData) {
  await requireSession();
  const firstRun = form.get('firstRunAt');
  if (typeof firstRun !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(firstRun)) {
    return 'Enter a first run date and time in UTC.';
  }

  const result = await createSchedule({
    message: form.get('message'),
    cadence: form.get('cadence'),
    firstRunAt: firstRun + ':00Z',
  });
  if (!result.ok) return result.body.issues?.[0]?.message ?? 'Could not create the schedule.';
  refresh();
  return null;
}

export async function pauseScheduleAction(id: string) {
  await requireSession();
  const result = await pauseSchedule(id);
  if (!result.ok) return 'Could not pause the schedule.';
  refresh();
  return null;
}
