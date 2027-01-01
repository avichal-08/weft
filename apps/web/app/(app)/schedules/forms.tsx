'use client';

import { useActionState, useState } from 'react';
import { createScheduleAction, pauseScheduleAction } from './actions';

const field = 'rounded-lg border border-line bg-surface px-3 py-2 text-sm';

export function CreateScheduleForm() {
  const [message, setMessage] = useState('');
  const [cadence, setCadence] = useState('once');
  const [firstRunAt, setFirstRunAt] = useState('');
  const [error, action, pending] = useActionState(
    async (previous: string | null, form: FormData) => {
      const result = await createScheduleAction(previous, form);
      if (!result) {
        setMessage('');
        setCadence('once');
        setFirstRunAt('');
      }
      return result;
    },
    null,
  );

  return (
    <form action={action} className="grid gap-3 rounded-xl border border-line bg-surface p-4">
      <label className="grid gap-1 text-sm">
        Prompt
        <textarea
          name="message"
          rows={3}
          required
          maxLength={20_000}
          className={field}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          readOnly={pending}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          Repeat
          <select
            name="cadence"
            className={field}
            value={cadence}
            onChange={(event) => setCadence(event.target.value)}
            disabled={pending}
          >
            <option value="once">Once</option>
            <option value="daily">Daily</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          First run (UTC)
          <input
            name="firstRunAt"
            type="datetime-local"
            required
            className={field}
            value={firstRunAt}
            onChange={(event) => setFirstRunAt(event.target.value)}
            readOnly={pending}
          />
        </label>
      </div>
      <button
        disabled={pending}
        className="justify-self-end rounded-full bg-fg px-4 py-2 text-sm font-medium text-bg disabled:opacity-50"
      >
        {pending ? 'Creating…' : 'Create schedule'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

export function PauseScheduleForm({ id }: { id: string }) {
  const [error, action, pending] = useActionState(pauseScheduleAction.bind(null, id), null);
  return (
    <form action={action} className="text-right">
      <button
        disabled={pending}
        className="rounded-lg px-2 py-1 text-sm text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50"
      >
        {pending ? 'Pausing…' : 'Pause'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}
