import type { Metadata } from 'next';
import Soundboard from '@/features/aria/components/Soundboard';

export const metadata: Metadata = { title: 'Soundboard' };

// /aria/soundboard: a screen full of buttons, each playing one of your sounds.
export default function SoundboardPage() {
  return <Soundboard />;
}
