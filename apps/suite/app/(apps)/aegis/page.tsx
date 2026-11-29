import type { Metadata } from 'next';
import Aegis from '../../../features/aegis/components/Aegis';
import '../../../features/aegis/aegis.css';

export const metadata: Metadata = { title: 'Aegis' };

export default function AegisPage() {
  return <Aegis />;
}
