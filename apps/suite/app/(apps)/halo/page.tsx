import type { Metadata } from 'next';
import Halo from '../../../features/halo/components/Halo';

export const metadata: Metadata = { title: 'Halo' };

export default function HaloPage() {
  return <Halo />;
}
