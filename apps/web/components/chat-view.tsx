import { CircleAlert, CircleCheck, CircleSlash, MessageCircleQuestion } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSession, runEventsFor } from '@/lib/api';
import { chatMarkdown } from '@/lib/chat-markdown';
import { parseDiff } from '@/lib/diff';
import { repoName, tokens } from '@/lib/format';
import { ACTIVE, type Finding, type Run, type RunEvent } from '@/lib/types';
import { Checks } from './checks';
import { Changes } from './changes';
import { AutoRefresh } from './auto-refresh';
import { ChatShell } from './chat-shell';
import { Composer } from './composer';
import { CopyButton } from './copy-button';
import { LiveWorkLog } from './live-work-log';
import { LogoMark } from './logo';
import { PendingTurn, PendingTurnProvider } from './pending-turn';
import { Prose } from './prose';
import { ShipControls } from './ship-controls';
import { WorkLog } from './work-log';

function Outcome({ run }: { run: Run }) {
  if (run.status === 'cancelled') {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <CircleSlash className="size-4" /> Stopped
      </p>
    );
  }
  if (run.status === 'succeeded') return null;
  if (run.kind === 'chat') {
    return (
      <p
        role="status"
        className="flex items-center gap-2 rounded-xl border border-warn/25 bg-warn-soft px-3.5 py-2.5 text-sm text-warn"
      >
        <CircleAlert className="size-4 shrink-0" />
        {run.failureDetail ?? 'This reply did not finish.'}
      </p>
    );
  }
  const why =
    run.failureKind === 'tests_failed'
      ? 'The tests still fail after this change'
      : run.failureKind?.startsWith('llm_')
        ? 'The model provider returned an error'
        : run.failureKind === 'apply_failed'
          ? 'The branch changed under this chat (was its PR merged?). Start a new chat'
          : run.failureKind === 'disk_limit'
            ? 'The sandbox ran out of disk space'
            : run.failureKind === 'budget'
              ? 'This turn hit its token limit; its changes so far are kept. Reply to continue'
              : "This turn didn't finish";
  return (
    <details className="group rounded-xl border border-warn/25 bg-warn-soft text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 text-warn">
        <CircleAlert className="size-4 shrink-0" />
        <span className="flex-1">{why}</span>
        <span className="text-xs opacity-70 group-open:hidden">Details</span>
      </summary>
      {run.failureDetail && (
        <pre className="max-h-56 overflow-auto border-t border-warn/20 px-3.5 py-2.5 font-mono text-xs whitespace-pre-wrap text-muted">
          {run.failureDetail}
        </pre>
      )}
    </details>
  );
}

function Turn({
  run,
  events,
  attempt,
  findings,
}: {
  run: Run;
  events: RunEvent[];
  attempt: number;
  findings: Finding[];
}) {
  const active = ACTIVE.includes(run.status);
  const markdown = run.summary && chatMarkdown(run.summary, run.chatSources);

  return (
    <li id={`turn-${run.id}`} className="grid grid-cols-1 gap-6">
      <div className="ml-auto grid max-w-[85%] justify-items-end gap-1">
        {run.mode === 'ask' && (
          <span className="flex items-center gap-1 text-[11px] text-faint">
            <MessageCircleQuestion className="size-3" /> Ask · read-only
          </span>
        )}
        <div className="rounded-2xl rounded-br-md border border-line bg-surface-2 px-4 py-2.5 text-[15px] leading-7 [overflow-wrap:anywhere] whitespace-pre-wrap">
          {run.task}
        </div>
      </div>
      <div id={`result-${run.id}`} className="group/turn flex gap-3.5">
        <LogoMark className="mt-0.5 size-6 shrink-0" />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-3">
          {active ? (
            <LiveWorkLog
              runId={run.id}
              kind={run.kind}
              attempt={attempt}
              events={events}
              startedAt={run.startedAt}
            />
          ) : (
            <WorkLog
              events={run.kind === 'chat' && run.status === 'cancelled' ? [] : events}
              active={false}
              startedAt={run.startedAt}
              finishedAt={run.finishedAt}
              reply={run.summary}
            />
          )}
          {!active && markdown && <Prose>{markdown}</Prose>}
          {run.kind === 'chat' && run.status === 'succeeded' && run.summary && (
            <div className="grid gap-2 text-sm text-muted">
              {!!run.chatSources?.length && (
                <div>
                  <p className="font-medium text-fg">Sources</p>
                  <ul className="mt-1 grid gap-1">
                    {run.chatSources.map(({ id, title, url }) => (
                      <li key={id}>
                        <a
                          className="hover:text-fg hover:underline"
                          href={url}
                          rel="noreferrer"
                          target="_blank"
                        >
                          {id} · {title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <a
                className="justify-self-start hover:text-fg hover:underline"
                href={`/api/runs/${run.id}/markdown`}
                download
              >
                Download Markdown
              </a>
            </div>
          )}
          {!active && <Outcome run={run} />}
          {!active && <Checks findings={findings} />}
          {!active && (
            <div className="-ml-1.5 flex items-center gap-1 text-xs text-faint opacity-0 transition group-hover/turn:opacity-100">
              {markdown && <CopyButton text={markdown} />}
              {run.testCommand && run.status === 'succeeded' && (
                <span className="flex items-center gap-1 px-1.5 text-ok">
                  <CircleCheck className="size-3.5" /> tests pass
                </span>
              )}
              <span className="px-1.5">
                {run.steps} steps · {tokens(run.inputTokens + run.outputTokens)} tokens
              </span>
              <Link
                href={`/runs/${run.id}`}
                className="rounded-md px-1.5 py-1 hover:bg-surface-3 hover:text-fg"
              >
                Inspect
              </Link>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function latestDiff(turns: Run[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]!.diff !== null) return turns[i]!.diff;
  }
  return null;
}

export async function ChatView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, { enqueueFailed }] = await Promise.all([params, searchParams]);
  const res = await getSession(id);
  if (!res.ok) {
    if (res.status === 404 || res.status === 400) notFound();
    return <p className="p-8 text-sm text-bad">Could not load this chat ({res.status}).</p>;
  }
  const session = res.data.session;
  const traces = await Promise.all(session.turns.map(runEventsFor));
  const last = session.turns.at(-1);
  const activeRunId = last && ACTIVE.includes(last.status) ? last.id : null;
  const repoUrl = session.kind === 'coding' ? session.repoUrl : null;
  const diff = repoUrl ? latestDiff(session.turns) : null;
  const lastCommit = session.commits.at(-1);
  const committed = lastCommit
    ? (session.turns.find((t) => t.turn === lastCommit.turn)?.diff ?? '')
    : '';
  const work = repoUrl ? session.turns.filter((t) => t.mode !== 'ask').at(-1) : undefined;
  const uncommitted = work?.status === 'succeeded' && !!work.diff && work.diff !== committed;
  const files = diff ? parseDiff(diff) : [];

  return (
    <ChatShell
      title={session.title}
      repo={repoUrl ? repoName(repoUrl) : ''}
      branch={session.baseRef}
      working={activeRunId !== null}
      stats={{
        files: files.length,
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
      }}
      changes={repoUrl && <Changes diff={diff} commits={session.commits} repoUrl={repoUrl} />}
      publish={
        repoUrl && (
          <ShipControls
            session={session}
            working={activeRunId !== null}
            uncommitted={uncommitted}
            findings={work?.checks ?? []}
          />
        )
      }
    >
      <AutoRefresh
        active={session.publishState === 'queued' || session.publishState === 'pushing'}
      />
      <PendingTurnProvider>
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6">
          <ol className="grid flex-1 grid-cols-1 content-start gap-14 pt-10 pb-6">
            {session.turns.map((run, i) => {
              const trace = traces[i];
              return (
                <Turn
                  key={run.id}
                  run={run}
                  events={trace?.ok ? trace.data.events : []}
                  attempt={trace?.ok ? trace.data.attempt : run.attempt}
                  findings={run.id === work?.id ? (run.checks ?? []) : []}
                />
              );
            })}
            <PendingTurn />
          </ol>
          {last?.status === 'queued' && last.id === enqueueFailed && (
            <p role="status" className="mt-4 rounded-lg border border-line p-3 text-sm text-bad">
              Your message was saved. The queue could not confirm delivery. If it stays queued,
              select Stop to cancel it before sending again.
            </p>
          )}
          <Composer
            kind={session.kind}
            sessionId={session.id}
            activeRunId={activeRunId}
            model={session.config.model ?? null}
            defaultMode={last?.mode ?? 'code'}
          />
        </div>
      </PendingTurnProvider>
    </ChatShell>
  );
}
