'use client';

import { useActionState, useState } from 'react';
import { deleteMemoryAction, saveMemoryAction, setAutomaticMemoryAction } from './actions';

const field = 'rounded-lg border border-line bg-surface px-3 py-2 text-sm';

export function AutomaticMemoryForm({ enabled }: { enabled: boolean }) {
  const [error, action, pending] = useActionState(setAutomaticMemoryAction, null);
  return (
    <form action={action} className="mb-4 rounded-xl border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p id="automatic-memory-label" className="text-sm font-medium">
            Automatic memory
          </p>
          <p id="automatic-memory-description" className="mt-1 text-xs text-muted">
            Weft reviews new messages you write in chats without a repository for lasting facts,
            preferences, and decisions. Turning this off keeps saved notes.
          </p>
        </div>
        <input type="hidden" name="enabled" value={String(!enabled)} />
        <button
          role="switch"
          aria-checked={enabled}
          aria-labelledby="automatic-memory-label"
          aria-describedby="automatic-memory-description"
          disabled={pending}
          className={`shrink-0 rounded-full border border-line px-3 py-1 text-sm font-medium disabled:opacity-50 ${enabled ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted'}`}
        >
          {enabled ? 'On' : 'Off'}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

export function SaveMemoryForm() {
  const [text, setText] = useState('');
  const length = [...text].length;
  const [error, action, pending] = useActionState(
    async (_previous: string | null, form: FormData) => {
      const result = await saveMemoryAction(form);
      if (!result) setText('');
      return result;
    },
    null,
  );
  return (
    <form action={action} className="grid gap-3 rounded-xl border border-line bg-surface p-4">
      <label className="grid gap-1 text-sm">
        Type
        <select name="kind" className={field} disabled={pending}>
          <option value="semantic">Fact or preference</option>
          <option value="episodic">Event or decision</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        Note
        <textarea
          name="text"
          required
          rows={3}
          aria-describedby="memory-length"
          className={field}
          value={text}
          readOnly={pending}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div className="flex items-center justify-between gap-3">
        <p id="memory-length" className={length > 300 ? 'text-xs text-bad' : 'text-xs text-muted'}>
          {length} / 300 characters
        </p>
        <button
          disabled={pending || !text.trim() || length > 300}
          className="rounded-full bg-fg px-4 py-2 text-sm font-medium text-bg disabled:opacity-50"
        >
          {pending ? 'Saving…' : 'Save note'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

export function DeleteMemoryForm({ id, text }: { id: string; text: string }) {
  const [error, action, pending] = useActionState(deleteMemoryAction.bind(null, id), null);
  return (
    <form action={action} className="text-right">
      <button
        disabled={pending}
        aria-label={`Delete note: ${text}`}
        className="rounded-lg px-2 py-1 text-sm text-bad hover:bg-bad-soft disabled:opacity-50"
      >
        {pending ? 'Deleting…' : 'Delete'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </form>
  );
}
