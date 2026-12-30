import { Suspense } from 'react';
import { ChatView } from '@/components/chat-view';
import { ChatSkeleton } from '@/components/skeletons';

export default function SessionPage({ params, searchParams }: PageProps<'/sessions/[id]'>) {
  return (
    <Suspense fallback={<ChatSkeleton />}>
      <ChatView params={params} searchParams={searchParams} />
    </Suspense>
  );
}
