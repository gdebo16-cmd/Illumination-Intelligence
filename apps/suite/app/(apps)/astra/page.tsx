import type { Metadata } from 'next';
import Astra from '../../../features/astra/components/Astra';

export const metadata: Metadata = { title: 'Astra' };

export default function AstraPage() {
  return <Astra />;
}
