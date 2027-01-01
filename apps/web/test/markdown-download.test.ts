import { afterEach, expect, it, vi } from 'vitest';
import { GET } from '../app/api/runs/[id]/markdown/route';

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
  const summary = '*Based on web search snippets.*\n\nCouncil report [S1](<https://example.org/>)';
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
  expect(await result.text()).toBe(
    summary + '\n\n## Sources\n\n- [S1 · Council \\[agenda\\]](<https://example.org/>)\n',
  );
  expect(getRun).toHaveBeenCalledExactlyOnceWith(id);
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
