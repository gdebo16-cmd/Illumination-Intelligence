import type { Metadata } from 'next';
import Eclipse from '../../../features/eclipse/components/Eclipse';

export const metadata: Metadata = { title: 'Eclipse' };

export default function EclipsePage() {
  return <Eclipse />;
}
