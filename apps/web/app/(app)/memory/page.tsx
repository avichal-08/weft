import Link from 'next/link';
import { Suspense } from 'react';
import { listMemories } from '@/lib/api';
import { requireSession } from '@/lib/session';
import { AutomaticMemoryForm, DeleteMemoryForm, SaveMemoryForm } from './forms';

async function MemoryContent() {
  await requireSession();
  const result = await listMemories();
  return (
    <>
      {result.ok && <AutomaticMemoryForm enabled={result.data.automatic} />}
      <SaveMemoryForm />
      <section aria-labelledby="saved-memories" className="mt-8">
        <h2 id="saved-memories" className="mb-3 text-lg font-semibold">
          Saved notes
        </h2>
        {!result.ok ? (
          <p role="alert" className="text-sm text-bad">
            Could not load saved notes.
          </p>
        ) : result.data.memories.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {result.data.memories.map((note) => (
              <li key={note.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted">
                    {note.kind === 'semantic' ? 'Fact or preference' : 'Event or decision'}
                    {' · '}
                    <time dateTime={note.createdAt}>{note.createdAt.slice(0, 10)}</time>
                    {' · '}
                    {note.embeddingStatus === 'embedded' ? 'Embedding saved' : 'Text-only'}
                    {' · '}
                    {note.source ? 'Automatic' : 'Manual'}
                    {note.source?.sessionId && (
                      <>
                        {' · '}
                        <Link
                          className="text-accent underline"
                          href={`/sessions/${note.source.sessionId}#turn-${note.source.runId}`}
                        >
                          Source turn {note.source.turn}
                        </Link>
                      </>
                    )}
                  </p>
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap">{note.text}</p>
                </div>
                <DeleteMemoryForm id={note.id} text={note.text} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No saved notes yet.</p>
        )}
      </section>
    </>
  );
}

export default function MemoryPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-8">
        <h1 className="text-2xl font-semibold">Memory</h1>
        <p className="mt-2 mb-6 text-sm text-muted">
          Save facts, preferences, events, or decisions for Weft to recall in chats without a
          repository.
        </p>
        <Suspense fallback={<p className="text-sm text-muted">Loading memory…</p>}>
          <MemoryContent />
        </Suspense>
      </div>
    </div>
  );
}
