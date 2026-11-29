import Conversations from '@/features/umbra/components/Conversations';

// The id comes from the address. Reading it here (on the server) means the first HTML already has it.
export default async function ConversationsPage({ params }: { params: Promise<{ botId: string }> }) {
  const { botId } = await params;
  return <Conversations key={botId} botId={botId} />;
}
