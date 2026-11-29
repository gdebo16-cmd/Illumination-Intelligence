import type { Metadata } from 'next';
import Aria from '@/features/aria/components/Aria';

export const metadata: Metadata = { title: 'Aria' };

// /aria: the sound creator.
export default function AriaPage() {
  return <Aria />;
}
