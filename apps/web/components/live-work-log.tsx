'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { LivePhase, Run, RunEvent } from '@/lib/types';
import { applyText, finalReply, streamingReply, type StepTexts, type TextChunk } from '@/lib/reply';
import { chatMarkdown } from '@/lib/chat-markdown';
import { MarkdownText } from './markdown';
import { WorkLog } from './work-log';

type Live = { attempt: number; events: RunEvent[]; phase: LivePhase | null; texts: StepTexts };
type Done = {
  reply: string | null;
  chatSources?: Run['chatSources'] | undefined;
  finishedAt: string;
  status: Run['status'] | null;
};

export function LiveWorkLog({
  runId,
  kind,
  attempt,
  events,
  startedAt,
}: {
  runId: string;
  kind: Run['kind'];
  attempt: number;
  events: RunEvent[];
  startedAt: string | null;
}) {
  const router = useRouter();
  const [live, setLive] = useState<Live>({ attempt, events, phase: null, texts: {} });
  const [since, setSince] = useState(startedAt);
  const [retry, setRetry] = useState(0);
  const [done, setDone] = useState<Done | null>(null);
  const latest = useRef(events);
  const latestTexts = useRef<StepTexts>({});
  const cursor = useRef({ attempt, after: events.at(-1)?.seq ?? -1 });

  useEffect(() => {
    const { attempt, after } = cursor.current;
    const source = new EventSource(`/api/runs/${runId}/stream?attempt=${attempt}&after=${after}`);
    let timer: ReturnType<typeof setTimeout> | undefined;

    source.addEventListener('attempt', (e) => {
      const { attempt } = JSON.parse(e.data) as { attempt: number };
      cursor.current = { attempt, after: -1 };
      latest.current = [];
      latestTexts.current = {};
      setLive({ attempt, events: [], phase: null, texts: {} });
    });
    source.addEventListener('phase', (e) => {
      const phase = JSON.parse(e.data) as LivePhase;
      setSince((s) => s ?? new Date().toISOString());
      setLive((l) => ({ ...l, phase }));
    });
    source.addEventListener('event', (e) => {
      const event = JSON.parse(e.data) as RunEvent;
      cursor.current = { ...cursor.current, after: event.seq };
      if (latest.current.some((x) => x.seq === event.seq)) return;
      const events = (latest.current = [...latest.current, event]);
      setLive((l) => ({ ...l, events }));
    });
    source.addEventListener('text', (e) => {
      const chunk = JSON.parse(e.data) as TextChunk;
      const texts = (latestTexts.current = applyText(latestTexts.current, chunk));
      setLive((l) => ({ ...l, texts }));
    });
    source.addEventListener('end', (e) => {
      const { status } = JSON.parse(e.data) as { status: Done['status'] };
      source.close();
      const last = latest.current.at(-1);
      setDone({
        reply: finalReply(kind, status, latest.current, latestTexts.current),
        chatSources: last?.type === 'llm' ? last.data.chatSources : undefined,
        finishedAt: new Date().toISOString(),
        status,
      });
      router.refresh();
    });
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED)
        timer = setTimeout(() => setRetry((n) => n + 1), 3000);
    };

    return () => {
      clearTimeout(timer);
      source.close();
    };
  }, [kind, runId, retry, router]);

  if (done) {
    return (
      <>
        <WorkLog
          events={kind === 'chat' && done.status === 'cancelled' ? [] : live.events}
          active={false}
          startedAt={since}
          finishedAt={done.finishedAt}
          reply={done.reply}
        />
        {done.reply && <MarkdownText>{chatMarkdown(done.reply, done.chatSources)}</MarkdownText>}
      </>
    );
  }

  const reply = streamingReply(live.events, live.texts);
  return (
    <>
      <WorkLog
        events={live.events}
        active
        phase={live.phase}
        startedAt={since}
        finishedAt={null}
        reply={reply}
      />
      {reply && <MarkdownText>{reply}</MarkdownText>}
    </>
  );
}
