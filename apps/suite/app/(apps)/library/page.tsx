import type { Metadata } from 'next';
import Library from '@/core/assets/Library';

export const metadata: Metadata = { title: 'Library' };

// /library: everything the person has made, from every creator (the asset index, core/assets).
export default function LibraryPage() {
  return <Library />;
}
