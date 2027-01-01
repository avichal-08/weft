import Link from 'next/link';
import { StatusBadge } from '@/components/status-badge';
import type { ScheduleOccurrence } from '@/lib/api';

export function UtcTime({ value }: { value: string }) {
  const display = value
    .replace(/:00\.000Z$/, 'Z')
    .replace(/\.000Z$/, 'Z')
    .slice(0, -1);
  return <time dateTime={value}>{display.replace('T', ' ')} UTC</time>;
}

export function OccurrenceDetails({
  occurrence: { intendedAt, status, sessionId, runId },
  prefix,
}: {
  occurrence: ScheduleOccurrence;
  prefix?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="text-muted">
        {prefix && `${prefix} `}
        <UtcTime value={intendedAt} />
      </span>
      <StatusBadge status={status} />
      {sessionId && (
        <>
          <Link className="underline" href={`/sessions/${sessionId}`}>
            Open chat
          </Link>
          <Link className="underline" href={`/sessions/${sessionId}#result-${runId}`}>
            View result
          </Link>
        </>
      )}
    </div>
  );
}
