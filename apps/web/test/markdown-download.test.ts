import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '../app/api/runs/[id]/markdown/route';
import { chatMarkdown } from '../lib/chat-markdown';

const { signedIn, getRun } = vi.hoisted(() => ({ signedIn: vi.fn(), getRun: vi.fn() }));
vi.mock('@/lib/session', () => ({ signedIn }));
vi.mock('@/lib/api', () => ({ getRun }));

const id = '00000000-0000-4000-8000-000000000003';
const get = () =>
  GET(new Request('https://weft.test/api/runs/' + id + '/markdown'), {
    params: Promise.resolve({ id }),
  });

afterEach(() => vi.resetAllMocks());

it('rejects unauthenticated downloads before looking up the reply', async () => {
  signedIn.mockResolvedValue(false);
  expect((await get()).status).toBe(401);
  expect(getRun).not.toHaveBeenCalled();
});

it('downloads the saved chat reply and source list with private cache headers', async () => {
  signedIn.mockResolvedValue(true);
  const summary =
    '*Based on web search snippets.*\n\nCouncil report [S1](<https://example.org/>)\n\n' +
    'More at https://bare.example.net, <https://autolink.example.net>, ' +
    'www.literal.example.net, and <person@example.net>. ' +
    'See [another page](https://model.example.net), [S99](https://fake.example.net), ' +
    'and <a href="https://html.example.net">HTML</a>.';
  getRun.mockResolvedValue({
    ok: true,
    data: {
      run: {
        id,
        kind: 'chat',
        status: 'succeeded',
        summary,
        chatSources: [{ id: 'S1', url: 'https://example.org/', title: 'Council [agenda]' }],
      },
    },
  });
  const result = await get();
  expect(result.status).toBe(200);
  expect(result.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
  expect(result.headers.get('Content-Disposition')).toBe(
    'attachment; filename="weft-reply-' + id + '.md"',
  );
  expect(result.headers.get('Cache-Control')).toBe('private, no-store');
  const exported = await result.text();
  expect(exported).toContain('## Sources');
  const html = renderMarkdown(exported);
  expect(hrefs(html)).toEqual(['https://example.org/', 'https://example.org/']);
  expect(html).toContain('<code>https://bare.example.net</code>');
  expect(html).toContain('<code>https://autolink.example.net</code>');
  expect(html).toContain('Council [agenda]');
  expect(getRun).toHaveBeenCalledExactlyOnceWith(id);
});

const renderMarkdown = (text: string) =>
  renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkGfm], skipHtml: true }, text),
  );

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);

it('renders only saved citation links in researched chat replies', () => {
  const answer =
    '**Council report** [S1](https://wrong.example.net), [S99](https://fake.example.net), ' +
    'https://bare.example.net, <https://auto.example.net>, &lt;https://old.example.net&gt;, ' +
    'https&#58;//entity.example.net, <person@example.net>, and https://example.org/.[^note]\n\n' +
    '[^note]: Only sources may be clickable.';
  const formatted = chatMarkdown(answer, [
    { id: 'S1', title: 'Agenda', url: 'https://example.org/' },
  ]);
  const html = renderMarkdown(formatted);
  expect(hrefs(html)).toEqual(['https://example.org/']);
  expect(html).toContain('<strong>Council report</strong>');
  expect(html).toContain('<code>https://bare.example.net</code>');
  expect(html).toContain('<code>https://auto.example.net</code>');
});

it('preserves ordinary chat formatting and links in chat and downloaded Markdown', async () => {
  const summary = '**See** <https://ordinary.example.net> and https://bare.example.net.';
  expect(chatMarkdown(summary, null)).toBe(summary);
  expect(hrefs(renderMarkdown(summary))).toEqual([
    'https://ordinary.example.net',
    'https://bare.example.net',
  ]);
  signedIn.mockResolvedValue(true);
  getRun.mockResolvedValue({
    ok: true,
    data: { run: { id, kind: 'chat', status: 'succeeded', summary, chatSources: null } },
  });
  expect(await (await get()).text()).toBe(summary + '\n');
});

it.each([
  { kind: 'coding', status: 'succeeded', summary: 'Code reply' },
  { kind: 'chat', status: 'cancelled', summary: null },
  { kind: 'chat', status: 'running', summary: null },
])('returns no attachment for $kind/$status', async (run) => {
  signedIn.mockResolvedValue(true);
  getRun.mockResolvedValue({ ok: true, data: { run } });
  expect((await get()).status).toBe(404);
});
