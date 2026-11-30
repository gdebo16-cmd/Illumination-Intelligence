import type { Metadata } from 'next';
import Aether from '@/features/aether/components/Aether';

export const metadata: Metadata = { title: 'Aether' };

export default function AetherPage() {
  return <Aether />;
}
