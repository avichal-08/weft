import { getRun } from '@/lib/api';
import { chatMarkdown } from '../../../../../lib/chat-markdown';
import { signedIn } from '@/lib/session';

export async function GET(_request: Request, ctx: RouteContext<'/api/runs/[id]/markdown'>) {
  if (!(await signedIn())) return Response.json({ error: 'unauthorized' }, { status: 401 });

  const { id } = await ctx.params;
  const result = await getRun(id);
  if (!result.ok) return new Response(null, { status: result.status });
  const { run } = result.data;
  if (run.kind !== 'chat' || run.status !== 'succeeded' || !run.summary) {
    return new Response(null, { status: 404 });
  }

  const sources = run.chatSources ?? [];
  const links = sources.map(({ id, title, url }) => {
    const label = title.replace(/[\\[\]<>*_~`]/g, '\\$&');
    return '- [' + id + ' · ' + label + '](<' + url + '>)';
  });
  const markdown = [
    chatMarkdown(run.summary, sources),
    ...(links.length ? ['## Sources', links.join('\n')] : []),
  ];
  return new Response(markdown.join('\n\n') + '\n', {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': 'attachment; filename="weft-reply-' + run.id + '.md"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
