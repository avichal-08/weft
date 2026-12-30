'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  cancelRun,
  createCommit,
  createSession,
  draftCommit,
  publishSession,
  sendMessage,
  type ApiError,
} from '@/lib/api';
import { requireSession } from '@/lib/session';
import type { FormState, RunMode } from '@/lib/types';

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const modeOf = (form: FormData): RunMode => (form.get('mode') === 'ask' ? 'ask' : 'code');

const describe = (status: number, body: ApiError) =>
  body.issues?.map((i) => `${i.path || 'request'}: ${i.message}`).join(' · ') ??
  body.message ??
  body.error ??
  `request failed (${status})`;

export async function createSessionAction(_prev: FormState, form: FormData): Promise<FormState> {
  await requireSession();
  const fields = {
    kind: form.get('kind') === 'chat' ? 'chat' : 'coding',
    repoUrl: text(form, 'repoUrl'),
    baseRef: text(form, 'baseRef'),
    testCommand: text(form, 'testCommand'),
    provider: text(form, 'provider'),
    model: text(form, 'model'),
    message: text(form, 'message'),
    mode: modeOf(form),
  };
  const config = {
    ...(fields.provider ? { provider: fields.provider } : {}),
    ...(fields.model ? { model: fields.model } : {}),
  };
  const res = await createSession(
    fields.kind === 'chat'
      ? { kind: 'chat', message: fields.message, config }
      : {
          kind: 'coding',
          repoUrl: fields.repoUrl,
          message: fields.message,
          mode: fields.mode,
          ...(fields.baseRef ? { baseRef: fields.baseRef } : {}),
          ...(fields.testCommand ? { testCommand: fields.testCommand } : {}),
          config,
        },
  );
  if (!res.ok) {
    const { error, session, run } = res.body;
    if (error === 'queue_unavailable' && session && run) {
      redirect('/sessions/' + session.id + '?enqueueFailed=' + run.id);
    }
    return { error: describe(res.status, res.body), fields };
  }
  redirect(`/sessions/${res.data.session.id}`);
}

export async function sendMessageAction(
  sessionId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  await requireSession();
  const message = text(form, 'message');
  if (!message) return {};
  const res = await sendMessage(sessionId, message, form.has('mode') ? modeOf(form) : undefined);
  if (!res.ok) {
    if (res.body.error === 'queue_unavailable' && res.body.run) {
      redirect('/sessions/' + sessionId + '?enqueueFailed=' + res.body.run.id);
    }
    const error =
      res.status === 409
        ? 'weft is still working on your last message.'
        : describe(res.status, res.body);
    return { error, fields: { message } };
  }
  refresh();
  return { sent: Date.now() };
}

export async function cancelRunAction(id: string): Promise<void> {
  await requireSession();
  await cancelRun(id);
  refresh();
}

export async function publishAction(sessionId: string): Promise<FormState> {
  await requireSession();
  const res = await publishSession(sessionId);
  if (!res.ok) return { error: describe(res.status, res.body) };
  refresh();
  return { sent: Date.now() };
}

export async function draftCommitAction(
  sessionId: string,
): Promise<{ message?: string; error?: string }> {
  await requireSession();
  const res = await draftCommit(sessionId);
  return res.ok ? { message: res.data.message } : { error: describe(res.status, res.body) };
}

export async function saveCommitAction(
  sessionId: string,
  message: string,
  openPullRequest: boolean,
): Promise<{ error?: string }> {
  await requireSession();
  const saved = await createCommit(sessionId, message);
  if (!saved.ok) return { error: describe(saved.status, saved.body) };
  if (openPullRequest) {
    const published = await publishSession(sessionId);
    if (!published.ok) {
      refresh();
      return {
        error: `Committed, but the pull request wasn't started: ${describe(published.status, published.body)}`,
      };
    }
  }
  refresh();
  return {};
}
