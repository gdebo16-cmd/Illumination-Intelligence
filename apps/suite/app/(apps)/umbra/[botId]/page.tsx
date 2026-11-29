import BotChatWithThread from '@/features/umbra/components/BotChatWithThread';

// The id comes from the address. Reading it here (on the server) means the first HTML already has it.
// ?thread=<id> (one of the Flicker's other conversations) is read in the browser by BotChatWithThread.
export default async function BotChatPage({ params }: { params: Promise<{ botId: string }> }) {
  const { botId } = await params;
  return <BotChatWithThread key={botId} botId={botId} />;
}
