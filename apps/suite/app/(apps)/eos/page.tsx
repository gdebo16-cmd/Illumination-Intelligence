import type { Metadata } from 'next';
import Eos from '@/features/eos/components/Eos';

export const metadata: Metadata = { title: 'Eos' };

export default function EosPage() {
  return <Eos />;
}
